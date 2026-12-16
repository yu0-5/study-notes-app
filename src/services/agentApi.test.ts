// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { streamAgent } from './agentApi';
import { finishAgent } from '../test/agentFixture';
import { agentRequestSchema, type AgentEvent } from '../../shared/agent';
const input = agentRequestSchema.parse({ requestId: '550e8400-e29b-41d4-a716-446655440000', taskType: 'study_materials', goal: '解释', primaryDocumentId: 'a',
  documents: [{ id: 'a', title: '资料', format: 'text', normalizedContent: '内容', contentHash: 'a'.repeat(64) }] });
const frames = () => { const events: AgentEvent[] = []; finishAgent(input, e => events.push(e)); return events; };
function mock(events: AgentEvent[]) {
  const bytes = new TextEncoder().encode(events.map(e => `event: ${e.data.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start(c) { for (const byte of bytes) c.enqueue(new Uint8Array([byte])); c.close(); } }),
    { headers: { 'Content-Type': 'text/event-stream' } })));
}
afterEach(() => vi.unstubAllGlobals());
it('逐字节解析任务中文与终结，返回正式报告', async () => {
  mock(frames()); expect((await streamAgent(input, new AbortController().signal, () => {})).title).toBe('核心原理');
});
it.each(['missing_done', 'wrong_request', 'out_of_order', 'extra_after_done', 'wrong_run'])(
  '拒绝归属、顺序或终结异常：%s', async kind => {
    const events = frames();
    if (kind === 'missing_done') events.pop();
    if (kind === 'wrong_request') events[1].requestId = '650e8400-e29b-41d4-a716-446655440000';
    if (kind === 'out_of_order') events[1].seq = 9;
    if (kind === 'wrong_run') events[1].runId = '650e8400-e29b-41d4-a716-446655440000';
    if (kind === 'extra_after_done') events.push(events[1]);
    mock(events); await expect(streamAgent(input, new AbortController().signal, () => {})).rejects.toThrow();
  });
it('即使引文与正文一致也拒绝错误的 PDF 页码', async () => {
  const events = frames();
  const ready = events[1].data;
  if (ready.type !== 'report_ready') throw new Error('fixture');
  const doc = { ...input.documents[0], format: 'pdf' as const, firstPage: 4 };
  ready.payload.sections[0].citations.push({ evidenceId: 'e', quote: '内容', evidence: {
    evidenceId: 'e', documentId: doc.id, title: doc.title, contentHash: doc.contentHash, chunkId: 'c',
    start: 0, end: 2, lineStart: 1, lineEnd: 1, text: '内容', page: 1 } });
  mock(events);
  await expect(streamAgent({ ...input, documents: [doc] }, new AbortController().signal, () => {})).rejects.toThrow('引用');
});

it('引用不能指向未授权的原文，即使事件结构合法', async () => {
  const events = frames(); const ready = events[1].data;
  if (ready.type !== 'report_ready') throw new Error('fixture');
  ready.payload.sections[0].citations.push({ evidenceId: 'e', quote: '伪造', evidence: {
    evidenceId: 'e', documentId: 'outside', title: '不属于本任务', contentHash: 'a'.repeat(64), chunkId: 'c',
    start: 0, end: 2, lineStart: 1, lineEnd: 1, text: '伪造' } });
  mock(events); await expect(streamAgent(input, new AbortController().signal, () => {})).rejects.toThrow('引用');
});
