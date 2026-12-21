// @vitest-environment node
import express from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { createAgentRouter } from './agentRuns.js';
import { createCorpus, hashDocument } from '../agent/corpus.js';
import type { AgentModel, ModelReply } from '../agent/modelAdapter.js';
import { streamAgent } from '../../src/services/agentApi.js';
import { agentRequestSchema, type AgentEvent } from '../../shared/agent.js';
import { jsonBodyParser } from '../middleware/jsonBody.js';

const text = '共享状态提升到公共父组件。';
const input = agentRequestSchema.parse({ requestId: '550e8400-e29b-41d4-a716-446655440000', taskType: 'study_materials', goal: '解释状态提升', primaryDocumentId: 'a',
  documents: [{ id: 'a', title: 'React', format: 'text', normalizedContent: text, contentHash: hashDocument(text) }] });
afterEach(() => vi.unstubAllGlobals());
async function withServer(model: AgentModel, test: (url: string, locked: () => boolean) => Promise<void>) {
  let locked = false;
  const app = express(); app.use(jsonBodyParser); app.use(createAgentRouter({ model, acquire: () => {
    if (locked) return null; locked = true; return () => { locked = false; };
  } }));
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const originalFetch = globalThis.fetch;
  vi.stubGlobal('fetch', ((url, options) => originalFetch(typeof url === 'string' && url.startsWith('/') ? base + url : url, options)) as typeof fetch);
  try { await test(base + '/api/agent/runs/stream', () => locked); }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}
const post = (url: string, body: unknown = input, signal?: AbortSignal) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });

it('继续研读只重读已保留的公式，重新登记编号、计入工具预算，拒绝失效分片', async () => {
  const source = '相邻正文不可见\n\n$$\nx_i^2\n$$\n\n后一段也不可见';
  const document = { ...input.documents[0], normalizedContent:source, contentHash:hashDocument(source) };
  const corpus = createCorpus([document]);
  const block = corpus.readBlocks('a', { page: 1, kind: 'formula' }).entries[0].evidence;
  const resume = { ...input, documents:[document], resumeChunks:[block.chunkId, block.chunkId] };
  let restored: unknown;
  await withServer(async messages => {
    restored = JSON.parse(messages.find(m => m.role === 'user' && m.content.includes('"restored":'))!.content!).restored;
    const report = {title:'平方', sections:[{id:'s',title:'公式',markdown:'平方项',basis:'source',
      citations:[{ref:'R1.1'}]}], limitations:[]};
    return { model:'fixture',content:'',outputTokens:20,toolCalls:[{ id:'report',type:'function',
      function:{name:'submit_report',arguments:JSON.stringify(report)} }] };
  }, async url => {
    expect((await post(url, {...resume,resumeChunks:[block.chunkId+'x']})).status).toBe(400);
    const events:AgentEvent[] = [];
    const report = await streamAgent(resume,new AbortController().signal,e => events.push(e));
    expect(restored).toMatchObject([[{blockType:'formula',quotes:{'R1.1':block.text}}]]);
    expect(JSON.stringify(restored)).not.toContain('不可见');
    expect(report.sections[0].citations[0].evidence).toEqual(block);
    expect(events.at(-1)?.data).toMatchObject({type:'run_completed',payload:{calls:2}});
  });
});

it('章节工具经过 HTTP/SSE 前端引用校验，最终报告携带真实原文快照', async () => {
  let round = 0;
  await withServer(async messages => {
    round++; const result = JSON.parse(messages.findLast(m => m.role === 'tool')?.content ?? '{}');
    const name = round === 1 ? 'get_document_outline' : round === 2 ? 'read_section' : 'submit_report';
    const args = round === 1 ? { documentId: 'a' } : round === 2 ? { sectionId: result.items[0].sectionId }
      : { title: '章节导学', sections: [{ id: 's', title: '核心结论', markdown: '由公共父组件管理状态。', basis: 'source',
        citations: [{ evidenceId: result.passages[0].evidenceId, quote: text }] }], limitations: [] };
    return { model: 'fixture', content: '', outputTokens: 20, toolCalls: [{ id: `section-${round}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
  }, async (_url, locked) => {
    const events: AgentEvent[] = [];
    const report = await streamAgent(input, new AbortController().signal, e => events.push(e));
    expect(report.sections[0].citations[0].evidence.text).toBe(text);
    expect(events.filter(e => e.data.type === 'tool_started').map(e => e.data.payload)).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: '查看资料章节结构' }), expect.objectContaining({ label: '阅读相关章节' }),
    ]));
    expect(events.at(-1)?.data.type).toBe('run_completed'); expect(locked()).toBe(false);
  });
});

it('真实 HTTP 经搜索和读取后拒绝错误引用，修正后才返回报告', async () => {
  let round = 0;
  let evidenceId = '';
  await withServer(async messages => {
    round++; const prev = messages.findLast(m => m.role === 'tool')!;
    const name = round === 1 ? 'search_documents' : round === 2 ? 'read_passage' : 'submit_report';
    if (round === 3) evidenceId = JSON.parse(prev.content!)[0].evidenceId;
    if (round === 4) expect(JSON.parse(prev.content!).error).toBeDefined();
    const args = round === 1 ? { query: '状态' } : round === 2 ? { chunkId: JSON.parse(prev.content!)[0].chunkId }
      : { title: '状态学习', sections: [{ id: 's1', title: '状态提升', markdown: '共享状态集中管理。', basis: 'source',
        citations: [{ evidenceId, quote: round === 3 ? '错误引文' : text }] }], limitations: [] };
    return { model: 'fixture', content: '', outputTokens: 20, toolCalls: [{ id: `call-${round}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
  }, async (_url, locked) => {
    const events: AgentEvent[] = [];
    const report = await streamAgent(input, new AbortController().signal, e => events.push(e));
    expect(report.sections[0].citations[0].evidence.text).toBe(text);
    expect(events.map(e => e.seq)).toEqual(events.map((_, i) => i + 1));
    const toolFailure = events.find(e => e.data.type === 'tool_failed');
    const reportEvents = events.filter(e => e.data.type === 'report_ready');
    expect(reportEvents).toHaveLength(1);
    expect(toolFailure?.seq).toBeLessThan(reportEvents[0].seq);
    expect(round).toBe(4);
    expect(events.at(-1)?.data.type).toBe('run_completed');
    expect(locked()).toBe(false);
  });
});
it('非法正文 hash 不占锁，忙碌拒绝，断开后可重试且旧模型回复不会执行', async () => {
  let aborted = false;
  let resolveOldModel: ((reply: ModelReply) => void) | undefined;
  const retryGoal = '重试：解释状态提升';
  const oldRounds = vi.fn();
  const chunkId = createCorpus(input.documents).chunks[0].chunkId;
  await withServer(async (messages, signal) => {
    const { goal } = JSON.parse(messages[1].content ?? '{}');
    if (goal === retryGoal) {
      const read = messages.findLast(message => message.role === 'tool');
      const name = read ? 'submit_report' : 'read_passage';
      const args = read ? { title: '状态提升', sections: [{ id: 's', title: '共享状态', markdown: '由公共父组件管理。', basis: 'source',
        citations: [{ evidenceId: JSON.parse(read.content)[0].evidenceId, quote: text }] }], limitations: [] } : { chunkId };
      return { model: 'retry-model', content: '', outputTokens: 20,
        toolCalls: [{ id: `retry-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
    }
    oldRounds();
    signal.addEventListener('abort', () => { aborted = true; }, { once: true });
    return new Promise(resolve => { resolveOldModel = resolve; });
  }, async (url, locked) => {
    expect((await post(url, { ...input, documents: [{ ...input.documents[0], contentHash: '0'.repeat(64) }] })).status).toBe(400);
    expect(locked()).toBe(false);
    const controller = new AbortController(); const response = await post(url, input, controller.signal);
    await vi.waitFor(() => expect(resolveOldModel).toBeTypeOf('function'));
    expect((await post(url)).status).toBe(409);
    controller.abort(); await response.body?.cancel().catch(() => {});
    await vi.waitFor(() => { expect(locked()).toBe(false); expect(aborted).toBe(true); });
    resolveOldModel?.({ model: 'old-model', content: '', outputTokens: 20,
      toolCalls: [{ id: 'late-call', type: 'function', function: { name: 'list_documents', arguments: '{}' } }] });

    const retry = { ...input, requestId: '550e8400-e29b-41d4-a716-446655440001', goal: retryGoal };
    const report = await streamAgent(retry, new AbortController().signal, () => {});
    expect(report.sections[0].citations[0].evidence.text).toBe(text);
    expect(oldRounds).toHaveBeenCalledTimes(1);
    expect(locked()).toBe(false);
  });
});
it('上游错误通过任务失败事件返回，前端不假报成功，锁仍释放', async () => {
  await withServer(async () => { throw new Error('模型不可用'); }, async (_url, locked) => {
    await expect(streamAgent(input, new AbortController().signal, () => {})).rejects.toThrow('模型不可用');
    expect(locked()).toBe(false);
  });
});

it('HTTP/SSE 引用编号无效时反馈可选编号，修正后交付精确引文', async () => {
  let round = 0;
  const id = createCorpus(input.documents).chunks[0].chunkId;
  await withServer(async messages => {
    round++;
    const previous = JSON.parse(messages.findLast(m => m.role === 'tool')?.content ?? '{}');
    if (round === 2) expect(previous[0].quotes).toEqual({ 'R1.1': text });
    if (round === 3) expect(previous.error.repair.availableRefs).toEqual(['R1.1']);
    const name = round === 1 ? 'read_passage' : 'submit_report';
    const args = round === 1 ? { chunkId: id } : { title: '讲解', sections: [{
      id: 's', title: '状态提升', markdown: '共享状态集中管理。', basis: 'source',
      citations: [{ ref: round === 2 ? 'R9.9' : previous.error.repair.availableRefs[0] }],
    }], limitations: [] };
    return { model: 'fixture', content: '', outputTokens: 24,
      toolCalls: [{ id: 'ref-' + round, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
  }, async () => {
    const events: AgentEvent[] = [];
    const result = await streamAgent(input, new AbortController().signal, event => events.push(event));
    expect(result.sections[0].citations[0]).toMatchObject({ evidenceId: id, quote: text });
    expect(events.filter(event => event.data.type === 'report_ready')).toHaveLength(1);
    expect(events.at(-1)?.data.type).toBe('run_completed');
  });
});

it('引用失败只保留逐字校验通过的章节。继续时拒绝失效片段，重读本次快照再生成报告', async () => {
  const id = createCorpus(input.documents).chunks[0].chunkId;
  let round = 0;
  let resume = false;
  await withServer(async messages => {
    const section = { id: 'ok', title: '共享状态', markdown: text, basis: 'source', citations: [{ ref: 'R1.1' }] };
    const bad = { ...section, id: 'bad', markdown: '不能保留', citations: [{ ref: 'R9.1' }] };
    const report = { title: '回答', sections: resume ? [section] : [section, bad], limitations: [] };
    if (resume) expect(JSON.parse(messages[2].content!).restored[0][0].quotes).toEqual({ 'R1.1': text });
    round++;
    return { model: 'fixture', content: '', outputTokens: 10, toolCalls: [{ id: String(round), type: 'function',
      function: { name: round === 1 ? 'read_passage' : 'submit_report', arguments: JSON.stringify(round === 1 ? { chunkId: id } : report) } }] };
  }, async (url, locked) => {
    const events: AgentEvent[] = [];
    await expect(streamAgent(input, new AbortController().signal, e => events.push(e))).rejects.toThrow('引用');
    const end = events.at(-1)!.data;
    expect(end.type).toBe('run_budget_exhausted');
    if (end.type !== 'run_budget_exhausted') return;
    expect(end.payload.partial?.sections.map(s => s.id)).toEqual(['ok']);
    expect(events.some(e => e.data.type === 'report_ready')).toBe(false);
    expect((await post(url, { ...input, resumeChunks: ['absent'] })).status).toBe(400);
    expect(locked()).toBe(false);
    resume = true;
    const resumed: AgentEvent[] = [];
    const result = await streamAgent({ ...input, resumeChunks: end.payload.passages?.map(e => e.chunkId) },
      new AbortController().signal, e => resumed.push(e));
    expect(result.sections[0].citations[0].quote).toBe(text);
    expect(resumed[0].runId).not.toBe(events[0].runId);
    expect(resumed.find(e => e.data.type === 'run_metrics')?.data.payload).toMatchObject({ restored: 1 });
    expect(resumed.at(-1)?.data.payload).toMatchObject({ calls: 2, rounds: 1 });
    expect(locked()).toBe(false);
  });
});
