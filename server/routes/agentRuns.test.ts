// @vitest-environment node
import express from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { createAgentRouter } from './agentRuns.js';
import { hashDocument } from '../agent/corpus.js';
import type { AgentModel } from '../agent/modelAdapter.js';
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

it('真实 HTTP + Runtime + 工具 + 前端消费者完整闭环，依据只能来自实际读取', async () => {
  let round = 0;
  await withServer(async messages => {
    round++; const prev = messages.findLast(m => m.role === 'tool')!;
    const name = round === 1 ? 'search_documents' : round === 2 ? 'read_passage' : 'submit_report';
    const args = round === 1 ? { query: '状态' } : round === 2 ? { chunkId: JSON.parse(prev.content!)[0].chunkId }
      : { title: '状态学习', sections: [{ id: 's1', title: '状态提升', markdown: '共享状态集中管理。', basis: 'source',
        citations: [{ evidenceId: JSON.parse(prev.content!)[0].evidenceId, quote: text }] }], limitations: [] };
    return { model: 'fixture', content: '', outputTokens: 20, toolCalls: [{ id: `call-${round}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
  }, async (_url, locked) => {
    const events: AgentEvent[] = [];
    const report = await streamAgent(input, new AbortController().signal, e => events.push(e));
    expect(report.sections[0].citations[0].evidence.text).toBe(text);
    expect(events.map(e => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events.at(-1)?.data.type).toBe('run_completed');
    expect(locked()).toBe(false);
  });
});
it('非法正文 hash 不占锁，忙碌拒绝，断开会停止忽略 signal 的上游并解锁', async () => {
  let aborted = false;
  await withServer(async (_messages, signal) => {
    signal.addEventListener('abort', () => { aborted = true; }, { once: true });
    return new Promise(() => {});
  }, async (url, locked) => {
    expect((await post(url, { ...input, documents: [{ ...input.documents[0], contentHash: '0'.repeat(64) }] })).status).toBe(400);
    expect(locked()).toBe(false);
    const controller = new AbortController(); const response = await post(url, input, controller.signal);
    expect((await post(url)).status).toBe(409);
    controller.abort(); await response.body?.cancel().catch(() => {});
    await vi.waitFor(() => { expect(locked()).toBe(false); expect(aborted).toBe(true); });
  });
});
it('上游错误通过任务失败事件返回，前端不假报成功，锁仍释放', async () => {
  await withServer(async () => { throw new Error('模型不可用'); }, async (_url, locked) => {
    await expect(streamAgent(input, new AbortController().signal, () => {})).rejects.toThrow('模型不可用');
    expect(locked()).toBe(false);
  });
});
