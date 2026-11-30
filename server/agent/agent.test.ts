// @vitest-environment node
import { expect, it } from 'vitest';
import { AGENT_LIMITS, agentRequestSchema, type AgentPayload, type DocumentSnapshot } from '../../shared/agent.js';
import { createCorpus, hashDocument } from './corpus.js';
import { executeTool } from './tools.js';
import { runAgent } from './runtime.js';
import { createAgentModelParser, type AgentModel } from './modelAdapter.js';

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
    const previous = messages.at(-1);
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
    if (count === 2) expect(messages.at(-1)?.content).toContain('UNKNOWN_TOOL');
    return { model: 'fixture', content: '', toolCalls: count === 1 ? [call('bad', 'delete_file', {})] : [], outputTokens: 2 };
  }, { ...AGENT_LIMITS, rounds: 2 });
  expect(events.some(e => e.type === 'tool_failed')).toBe(true);
  expect(events.at(-1)?.type).toBe('run_budget_exhausted');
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
