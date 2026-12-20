// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { AGENT_LIMITS, agentRequestSchema, type AgentPayload, type DocumentSnapshot } from '../../shared/agent.js';
import { createCorpus, hashDocument } from './corpus.js';
import { executeTool } from './tools.js';
import { runAgent } from './runtime.js';
import { callAgentModel, createAgentModelParser, type AgentModel } from './modelAdapter.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

export function snapshot(id = 'a', content = '共享状态提升到公共父组件。\nContext 用于跨层级共享信息。'): DocumentSnapshot {
  return { id, title: `资料 ${id}`, format: 'markdown', normalizedContent: content, contentHash: hashDocument(content) };
}
const request = () => agentRequestSchema.parse({ requestId: '550e8400-e29b-41d4-a716-446655440000', taskType: 'study_materials',
  goal: '解释状态提升', primaryDocumentId: 'a', documents: [snapshot()] });
const call = (id: string, name: string, args: unknown) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
const report = (evidenceId: string) => ({ title: '学习讲解', sections: [{ id: 's1', title: '状态提升', markdown: '状态应放在公共父组件。',
  basis: 'source', citations: [{ evidenceId, quote: '共享状态提升到公共父组件。' }] }], limitations: [] });

it('资料快照校验范围、重复 ID、总预算与版本，不信任客户端 hash', () => {
  const input = request();
  expect(() => createCorpus([{ ...snapshot(), contentHash: '0'.repeat(64) }])).toThrow('版本');
  expect(agentRequestSchema.safeParse({ ...input, documents: [snapshot(), snapshot()] }).success).toBe(false);
  expect(agentRequestSchema.safeParse({ ...input, primaryDocumentId: 'other' }).success).toBe(false);
  expect(agentRequestSchema.safeParse({ ...input, documents: [snapshot('a', '😀'.repeat(30000)), snapshot('b', '字'.repeat(30000))] }).success).toBe(false);
});
it('中文与 emoji 分段不拆代理对、范围精确，搜索和邻段只读本次资料', () => {
  const docs = [snapshot('a', '# 状态\n' + '😀共享状态。'.repeat(550)), snapshot('b', '其他内容')];
  const corpus = createCorpus(docs);
  for (const chunk of corpus.chunks) {
    expect(docs.find(d => d.id === chunk.documentId)!.normalizedContent.slice(chunk.start, chunk.end)).toBe(chunk.text);
    expect(Array.from(chunk.text).length).toBeLessThanOrEqual(1200);
    expect(chunk.text).not.toMatch(/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u);
  }
  const hit = corpus.search('共享状态', undefined, 5)[0]; expect(hit.documentId).toBe('a');
  expect(corpus.read.size).toBe(0);
  expect(corpus.passage(hit.chunkId, 1).every(e => e.documentId === 'a')).toBe(true);
  expect(() => corpus.search('内容', ['outside'], 5)).toThrow('本次');
  expect(() => corpus.passage('outside', 0)).toThrow('不存在');
});
it('工具执行拒绝未知、非法参数、未读和伪造引用，成功报告保留原文版本', () => {
  const corpus = createCorpus([snapshot()]); const chunk = corpus.chunks[0];
  expect(() => executeTool(corpus, 'constructor', '{}')).toThrow('未知');
  expect(() => executeTool(corpus, 'read_passage', '{')).toThrow('JSON');
  expect(() => executeTool(corpus, 'search_documents', JSON.stringify({ query: '状态', extra: 'x' }))).toThrow();
  expect(() => executeTool(corpus, 'submit_report', JSON.stringify(report(chunk.evidenceId)))).toThrow('已读取');
  executeTool(corpus, 'read_passage', JSON.stringify({ chunkId: chunk.chunkId }));
  const bad = report(chunk.evidenceId); bad.sections[0].citations[0].quote = '原文没有说的话';
  expect(() => executeTool(corpus, 'submit_report', JSON.stringify(bad))).toThrow('不一致');
  const result = executeTool(corpus, 'submit_report', JSON.stringify(report(chunk.evidenceId)));
  expect(result.report!.sections[0].citations[0].evidence).toEqual(chunk);
});
it('工具结果预算包含元数据，未交付的邻段不会被登记为已读证据', () => {
  const corpus = createCorpus([{ ...snapshot('a', '状态'.repeat(2500)), title: '长标题'.repeat(160) }]);
  const result = corpus.passage(corpus.chunks[1].chunkId, 1);
  expect(Array.from(JSON.stringify(result)).length).toBeLessThanOrEqual(AGENT_LIMITS.toolResultPoints);
  expect(result[0].chunkId).toBe(corpus.chunks[1].chunkId);
  expect([...corpus.read.keys()]).toEqual(result.map(e => e.evidenceId));
  expect(corpus.search('状态', undefined, 5).length).toBeGreaterThan(0);
});
it('模型自主搜索、实际读取再提交，调用与结果正确配对，首轮没有全文', async () => {
  const input = request(); const corpus = createCorpus(input.documents); const events: AgentPayload[] = [];
  let round = 0;
  const model: AgentModel = async messages => {
    round++;
    if (round === 1) expect(JSON.stringify(messages)).not.toContain(input.documents[0].normalizedContent);
    const previous = messages.findLast(m => m.role === 'tool');
    const tool = round === 1 ? call('c1', 'search_documents', { query: '状态' }) : round === 2
      ? call('c2', 'read_passage', { chunkId: JSON.parse(previous!.content!)[0].chunkId })
      : call('c3', 'submit_report', report(JSON.parse(previous!.content!)[0].evidenceId));
    return { model: 'fixture', content: '', toolCalls: [tool], outputTokens: 20 };
  };
  await runAgent(input, corpus, new AbortController().signal, async e => { events.push(e); }, model);
  expect(events.at(-1)).toMatchObject({ type: 'run_completed', payload: { rounds: 3, calls: 3, outputTokens: 60 } });
  expect(events.filter(e => e.type === 'report_ready')).toHaveLength(1);
});
it('错误结果可回传后修正，反复无工具响应受轮次预算限制', async () => {
  const input = request(); const events: AgentPayload[] = []; let count = 0;
  await runAgent(input, createCorpus(input.documents), new AbortController().signal, async e => { events.push(e); }, async messages => {
    count++;
    if (count === 2) expect(messages.findLast(m => m.role === 'tool')?.content).toContain('UNKNOWN_TOOL');
    return { model: 'fixture', content: '', toolCalls: count === 1 ? [call('bad', 'delete_file', {})] : [], outputTokens: 2 };
  }, { ...AGENT_LIMITS, rounds: 3 });
  expect(events.some(e => e.type === 'tool_failed')).toBe(true);
  expect(events.at(-1)?.type).toBe('run_budget_exhausted');
});
it('持续检索时预留最后两轮，只允许提交报告，错误引用可在最后一轮修正', async () => {
  const input = request(); const corpus = createCorpus(input.documents); const events: AgentPayload[] = [];
  const chunk = corpus.chunks[0]; let round = 0;
  await runAgent(input, corpus, new AbortController().signal, async e => { events.push(e); }, async (_messages, _signal, _max, options) => {
    round++;
    expect(options?.reportOnly).toBe(round >= 5);
    let tool;
    if (round < 5) tool = round === 2 ? call(`c${round}`, 'read_passage', { chunkId: chunk.chunkId })
      : call(`c${round}`, 'search_documents', { query: `状态 ${round}` });
    else {
      const result = report(chunk.evidenceId);
      if (round === 5) result.sections[0].citations[0].quote = '错误引用';
      tool = call(`c${round}`, 'submit_report', result);
    }
    return { model: 'fixture', content: '', toolCalls: [tool], outputTokens: 20 };
  }, AGENT_LIMITS);
  expect(events.some(e => e.type === 'tool_failed' && e.payload.message.includes('不一致'))).toBe(true);
  expect(events.at(-1)).toMatchObject({ type: 'run_completed', payload: { rounds: 6, calls: 6 } });
});
it('缺少 usage 时保守计费也为提交及修正留出输出额度', async () => {
  const input = request(); const corpus = createCorpus(input.documents); const chunk = corpus.chunks[0];
  const events: AgentPayload[] = []; let round = 0;
  await runAgent(input, corpus, new AbortController().signal, async e => { events.push(e); }, async (_messages, _signal, maxTokens, options) => {
    round++;
    expect(maxTokens).toBe(3000);
    expect(options?.reportOnly).toBe(round >= 3);
    const tool = round === 1 ? call('s', 'search_documents', { query: '状态' }) : round === 2
      ? call('r', 'read_passage', { chunkId: chunk.chunkId }) : call('done', 'submit_report', report(chunk.evidenceId));
    return { model: 'fixture', content: '', toolCalls: [tool], outputTokens: null };
  });
  expect(events.at(-1)).toMatchObject({ type: 'run_completed', payload: { rounds: 3, outputTokens: null } });
});
it('检索调用逼近上限时拒绝超额批次，保留提交机会且不执行新读取', async () => {
  const input = request(); const corpus = createCorpus(input.documents); const chunk = corpus.chunks[0];
  const events: AgentPayload[] = []; let round = 0;
  await runAgent(input, corpus, new AbortController().signal, async e => { events.push(e); }, async (_messages, _signal, _maxTokens, options) => {
    round++;
    const toolCalls = round === 1 ? [call('r', 'read_passage', { chunkId: chunk.chunkId })] : round === 2
      ? [call('s1', 'search_documents', { query: '状态' }), call('s2', 'search_documents', { query: 'Context' })]
      : [call('done', 'submit_report', report(chunk.evidenceId))];
    if (round === 3) expect(options?.reportOnly).toBe(true);
    return { model: 'fixture', content: '', toolCalls, outputTokens: 20 };
  }, { ...AGENT_LIMITS, calls: 4 });
  expect(events.filter(e => e.type === 'tool_failed')).toHaveLength(2);
  expect(events.at(-1)).toMatchObject({ type: 'run_completed', payload: { calls: 2 } });
});
it('收尾阶段模型无视工具限制时不再执行读取，也不会绕过未读引用校验', async () => {
  const input = request(); const corpus = createCorpus(input.documents); const chunk = corpus.chunks[0];
  const events: AgentPayload[] = []; let round = 0;
  await runAgent(input, corpus, new AbortController().signal, async e => { events.push(e); }, async () => {
    round++;
    return { model: 'fixture', content: '', outputTokens: 20, toolCalls: [round === 1
      ? call('r', 'read_passage', { chunkId: chunk.chunkId }) : call('done', 'submit_report', report(chunk.evidenceId))] };
  }, { ...AGENT_LIMITS, rounds: 2 });
  expect(corpus.read.size).toBe(0);
  expect(events.filter(e => e.type === 'tool_failed')).toHaveLength(2);
  expect(events.some(e => e.type === 'report_ready')).toBe(false);
  expect(events.at(-1)?.type).toBe('run_budget_exhausted');
});
it('检索阶段超时后丢弃未完成回复，使用预留时间提交已有证据', async () => {
  const input = request(); const corpus = createCorpus(input.documents); const events: AgentPayload[] = [];
  const chunk = corpus.chunks[0]; let round = 0;
  await runAgent(input, corpus, new AbortController().signal, async e => { events.push(e); }, async (_messages, _signal, _maxTokens, options) => {
    round++;
    if (round === 2) return new Promise(() => {});
    if (round === 3) expect(options?.reportOnly).toBe(true);
    return { model: 'fixture', content: '', outputTokens: 20, toolCalls: [round === 1
      ? call('r', 'read_passage', { chunkId: chunk.chunkId }) : call('done', 'submit_report', report(chunk.evidenceId))] };
  }, { ...AGENT_LIMITS, totalMs: 300, modelMs: 100 });
  expect(events.at(-1)?.type).toBe('run_completed');
  expect(events.flatMap(e => e.type === 'model_started' ? [e.payload.label] : []).at(-1)).toBe('整理讲解并核对原文引用');
});
it('报告阶段发送指定 submit_report 的 API 参数，工具列表只剩报告，保持非思考模式', async () => {
  vi.stubEnv('MODEL_API_KEY', 'test-key'); vi.stubEnv('MODEL_BASE_URL', 'https://api.deepseek.com'); vi.stubEnv('MODEL_NAME', 'deepseek-flash');
  const frame = `data: ${JSON.stringify({ model: 'fixture', choices: [{ index: 0, delta: { tool_calls: [
    { index: 0, ...call('done', 'submit_report', report('e')) },
  ] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`;
  const fetchMock = vi.fn(async () => new Response(frame, { headers: { 'Content-Type': 'text/event-stream' } }));
  vi.stubGlobal('fetch', fetchMock);
  await callAgentModel([], new AbortController().signal, 3000, { reportOnly: true });
  const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(body.tool_choice).toEqual({ type: 'function', function: { name: 'submit_report' } });
  expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(['submit_report']);
  expect(body.thinking).toEqual({ type: 'disabled' });
});
it('取消忽略 signal 的模型也会结束等待，不执行迟到工具', async () => {
  const controller = new AbortController(); const input = request(); const events: AgentPayload[] = [];
  const pending = runAgent(input, createCorpus(input.documents), controller.signal, async e => { events.push(e); }, () => new Promise(() => {}));
  controller.abort(); await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(events.some(e => e.type === 'tool_started')).toBe(false);
});
it('工具参数按 index 跨字节收齐；截断、长度结束、重复 ID 不交付执行', () => {
  const frame = (delta: unknown, finish_reason: string | null = null) => `data: ${JSON.stringify({ model: 'm', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  const source = frame({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'search_documents', arguments: '{"query":"状' } }] })
    + frame({ tool_calls: [{ index: 0, function: { arguments: '态"}' } }] }, 'tool_calls') + 'data: [DONE]\n\n';
  const parser = createAgentModelParser();
  for (const byte of new TextEncoder().encode(source)) parser.push(new Uint8Array([byte]));
  expect(parser.finish().toolCalls[0].function.arguments).toBe('{"query":"状态"}');
  const incomplete = createAgentModelParser(); incomplete.push(new TextEncoder().encode(frame({ content: '半截' })));
  expect(() => incomplete.finish()).toThrow('未完整');
  const length = createAgentModelParser(); expect(() => length.push(new TextEncoder().encode(frame({}, 'length')))).toThrow('长度');
});
