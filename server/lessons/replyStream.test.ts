// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import type { LessonCue, LessonReply } from '../../shared/lesson.js';
import { createCorpus, hashDocument } from '../agent/corpus.js';
import { requestDeepSeekCompletion } from '../services/deepSeekClient.js';
import { collectEvidence, createLessonGraph, initialLesson } from './graph.js';
import { deepSeekLessonModel, type LessonModel } from './model.js';

vi.mock('../services/deepSeekClient.js', () => ({ requestDeepSeekCompletion: vi.fn() }));
const request = vi.mocked(requestDeepSeekCompletion);
beforeEach(() => { request.mockReset(); });

const text = '两个子组件共享的状态应提升到最近的共同父组件。';
const first = { narration: '父组件统一保存状态。', takeaway: '父组件保存 "a}b" 和 \\}', sourceRef: 'R1.1' };
const second = { narration: '子组件读取同一份状态。', takeaway: '状态共享', sourceRef: 'R1.1' };
const head = '{"sentences":[';

function ask(model: LessonModel = deepSeekLessonModel) {
  const corpus = createCorpus([{ id: 'a', title: '讲义', format: 'text', normalizedContent: text, contentHash: hashDocument(text) }]);
  const current: LessonCue = { id: 'main-1', kind: 'main', title: '状态提升', narration: text, board: [], citations: [] };
  const lesson = { ...initialLesson('状态提升', 'a'), ...collectEvidence(corpus, '状态提升', 'a'),
    phase: 'listening' as const, current, segments: [current], check: { prompt: '问题', criterion: '内部判分依据' } };
  const controller = new AbortController();
  const published: LessonCue[] = [];
  const graph = createLessonGraph(corpus, model, controller.signal, run => run(), cue => published.push(cue));
  const result = graph.invoke({ lesson, action: { type: 'ask', text: '为什么提升？' } }, { signal: controller.signal });
  return { published, result, controller };
}

function stream(tool = 'explain_sentences') {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(value) { writer = value; } });
  request.mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
  const event = (delta: object, finish_reason: string | null = null) => {
    const json = JSON.stringify({ model: 'fixture', choices: [{ index: 0, delta, finish_reason }] });
    const bytes = new TextEncoder().encode('data: ' + json + '\n\n');
    const split = bytes.findIndex(b => b > 127) + 1;
    writer.enqueue(bytes.slice(0, split));
    writer.enqueue(bytes.slice(split));
  };
  let started = false;
  return {
    send(value: string) {
      event({ tool_calls: [{ index: 0, id: 'id', function: { name: started ? undefined : tool, arguments: value } }] });
      started = true;
    },
    end() {
      event({}, 'tool_calls');
      writer.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
      writer.close();
    },
  };
}

it('工具参数跨 SSE 和 UTF-8 分片，完整首句在下一句和 DONE 前发布，终稿与已发内容一致', async () => {
  const source = stream();
  const { result, published } = ask();
  const item = JSON.stringify(first);
  source.send(head + item.slice(0, -1));
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(published).toHaveLength(0);
  expect(JSON.stringify(request.mock.calls[0][0])).not.toContain('内部判分依据');
  source.send('}');
  await vi.waitFor(() => expect(published).toHaveLength(1));
  expect(published[0]).toMatchObject({ id: 'reply-2', kind: 'reply', narration: first.narration,
    board: [{ id: 'sentence-1', label: first.takeaway }], citations: [{ quote: text }] });
  source.send(',' + JSON.stringify(second) + ']}');
  await vi.waitFor(() => expect(published).toHaveLength(2));
  source.end();
  const cue = (await result).lesson.current!;
  expect(cue.speechParts).toEqual(published.map(p => p.narration));
  expect(cue.narration).toBe(first.narration + second.narration);
  expect(cue.board).toEqual(published.flatMap(p => p.board));
  expect(cue.citations).toEqual(published[0].citations);
});

it('未发布时允许一次修正，首轮的非法引文及半截内容不泄漏', async () => {
  const bad = stream();
  bad.send(head + JSON.stringify({ ...first, sourceRef: 'R9.9' }) + ',');
  bad.end();
  const retry = stream();
  retry.send(JSON.stringify({ sentences: [second] }));
  retry.end();
  const { result, published } = ask();
  expect((await result).lesson.current?.narration).toBe(second.narration);
  expect(request).toHaveBeenCalledTimes(2);
  expect(published).toHaveLength(1);
});

it.each([
  { ...second, sourceRef: 'R99.9' },
  { ...second, narration: '不应念出 $x$ 公式。' },
  { ...second, criterion: '额外属性' },
])('已发布后拒绝非法后续句，不重试、不发布坏句 %#', async bad => {
  const source = stream();
  source.send(JSON.stringify({ sentences: [first, bad] }));
  source.end();
  const { result, published } = ask();
  await expect(result).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
  expect(published.map(p => p.narration)).toEqual([first.narration]);
});

it('已取消的答疑丢弃后续语句', async () => {
  const source = stream();
  const { result, published, controller } = ask();
  source.send(head + JSON.stringify(first));
  await vi.waitFor(() => expect(published).toHaveLength(1));
  controller.abort();
  source.send(',' + JSON.stringify(second) + ']}');
  source.end();
  await expect(result).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
  expect(published.map(p => p.narration)).toEqual([first.narration]);
});

it('其它工具的参数即使格式相同也不会播出', async () => {
  const source = stream('check_understanding');
  source.send(JSON.stringify({ sentences: [first] }));
  source.end();
  const { result, published } = ask();
  await expect(result).rejects.toThrow(/指定工具/);
  expect(published).toHaveLength(0);
});

it('已发首句后，即使 SSE 正常结束也不能接受截断的工具参数', async () => {
  const source = stream();
  source.send(head + JSON.stringify(first) + ',{"narration":');
  source.end();
  const { result, published } = ask();
  await expect(result).rejects.toThrow(/参数格式/);
  expect(request).toHaveBeenCalledOnce();
  expect(published.map(p => p.narration)).toEqual([first.narration]);
});

it('图层先核对实际原文，并隔离失败尝试及已完成尝试的迟到回调', async () => {
  const valid: LessonReply = { title: '答疑', narration: first.narration, board: [], citations: [] };
  let stale: ((reply: LessonReply) => void) | undefined;
  const { result, published } = ask({ ...deepSeekLessonModel, async reply(input, _, emit) {
    if (!input.correction) {
      stale = emit;
      emit!({ ...valid, citations: [{ evidenceId: input.evidence[0].evidenceId, quote: '资料中找不到这一句话。' }] });
    }
    stale!({ ...valid, narration: '失败尝试的迟到句子。' });
    stale = emit;
    emit!(valid);
    return valid;
  } });
  expect((await result).lesson.current?.speechParts).toEqual([valid.narration]);
  stale!({ ...valid, narration: '最终稿后的迟到句子。' });
  expect(published.map(p => p.narration)).toEqual([valid.narration]);
});
