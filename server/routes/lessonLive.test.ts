// @vitest-environment node
import { once, on } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import WebSocket from 'ws';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { LessonAction, LessonSnapshot } from '../../shared/lesson.js';
import { lessonSentences } from '../../shared/lessonAudio.js';
import { liveServerSchema, packAudio, unpackAudio, type LiveClientMessage } from '../../shared/lessonLive.js';
import { demoDocuments } from '../../src/data/demoDocuments.js';
import { hashDocument } from '../agent/corpus.js';
import { demoLessonModel } from '../lessons/model.js';
import type { LearningHistory } from '../repositories/history.js';
import { demoLessonVoice } from '../voice/lessonVoice.js';
import { createLessonRouter } from './lessons.js';

const doc = demoDocuments[0];
const input = { requestId: crypto.randomUUID(), taskType: 'study_materials', goal: '讲解会计确认、计量和传递',
  primaryDocumentId: doc.id, documents: [{ id: doc.id, title: doc.title, format: doc.format,
    normalizedContent: doc.content, contentHash: hashDocument(doc.content) }] };

async function openClass(options: Partial<Parameters<typeof createLessonRouter>[0]> = {}) {
  const app = express();
  const router = createLessonRouter({ model: demoLessonModel, voice: demoLessonVoice, acquire: () => () => {}, ...options });
  app.use(express.json(), (_req, res, next) => { res.locals.userId = 'student'; next(); }, router);
  const server = createServer(app).listen(0, '127.0.0.1');
  router.attachSpeech(server);
  const sockets: WebSocket[] = [];
  onTestFinished(async () => {
    for (const socket of sockets) socket.terminate();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const response = await fetch(origin + '/api/lessons', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input) });
  expect(response.status).toBe(201);
  const lesson = await response.json() as LessonSnapshot;
  expect(lesson.realtime).toBe(true);
  function connect(from = origin, cookie = 'session=ok') {
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/api/lessons/' + lesson.lessonId + '/live',
      { origin: from, headers: { Cookie: cookie } });
    sockets.push(socket);
    return socket;
  }
  const socket = connect();
  const events = on(socket, 'message');
  async function next() {
    const event = await events.next();
    if (event.done) throw new Error('课堂连接已结束');
    const [bytes, binary] = event.value;
    return binary ? { type: 'pcm' as const, ...unpackAudio(bytes) } : liveServerSchema.parse(JSON.parse(bytes.toString()));
  }
  function send(message: LiveClientMessage | ArrayBuffer) {
    socket.send(message instanceof ArrayBuffer ? message : JSON.stringify(message));
  }
  function act(current: LessonSnapshot, action: LessonAction['action']) {
    const actionId = crypto.randomUUID();
    send({ type: 'action', envelope: { turn: current.turn, cueId: current.cue?.id ?? null, actionId, action } });
    return actionId;
  }
  expect(await next()).toEqual({ type: 'snapshot', lesson });
  return { lesson, connect, socket, next, send, act };
}

it('流式下发首帧，取消后立即重播，丢弃旧尾帧，拒绝伪造句子索引', async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const spoken: string[] = [];
  let firstSignal: AbortSignal | undefined;
  const { lesson, send, next } = await openClass({ voice: { ...demoLessonVoice,
    async synthesizeStream(text, signal, emit) {
      spoken.push(text);
      emit(Buffer.of(1, 2), 24000);
      if (spoken.length === 1) { firstSignal = signal; await pending; }
      emit(Buffer.of(3, 4), 24000);
    },
  } });
  const cue = lesson.cue!;
  const start = { type: 'tts.start' as const, cueId: cue.id, turn: lesson.turn, index: 0 };
  send({ ...start, streamId: 1 });
  expect(await next()).toMatchObject({ type: 'pcm', streamId: 1, seq: 0, rate: 24000 });
  send({ type: 'cancel', streamId: 1 });
  send({ ...start, streamId: 2 });
  expect(await next()).toMatchObject({ type: 'pcm', streamId: 2, seq: 0 });
  expect(firstSignal?.aborted).toBe(true);
  release();
  expect(await next()).toMatchObject({ type: 'pcm', streamId: 2, seq: 1 });
  expect(await next()).toEqual({ type: 'tts.end', streamId: 2 });
  send({ ...start, streamId: 3, index: 7 });
  expect(await next()).toMatchObject({ type: 'error', streamId: 3 });
  expect(spoken).toEqual(Array(2).fill(lessonSentences(cue)[0]));
  send({ type: 'ping' });
  expect(await next()).toEqual({ type: 'pong' });
});

it('一条连接插话、拒绝乱序录音、转写、预播答疑首句，重连读到已提交回合', async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const { lesson, send, act, next, connect } = await openClass({
    model: { ...demoLessonModel, async reply(input, signal, publish) {
      const part = await demoLessonModel.reply(input, signal);
      publish!(part);
      await wait;
      return part;
    } },
    voice: { ...demoLessonVoice, stream: (_signal, partial) => {
      let finish!: () => void;
      const result = new Promise<string>(resolve => { finish = () => resolve('为什么要确认？'); });
      return { result, finish, write() { partial('为什么'); } };
    } },
  });
  const actionId = act(lesson, { type: 'interrupt' });
  const interrupted = await next();
  expect(interrupted).toMatchObject({ type: 'snapshot', actionId, lesson: { phase: 'listening' } });
  if (interrupted.type !== 'snapshot') throw new Error('未打断');
  const current = interrupted.lesson;
  const start = { type: 'asr.start' as const, turn: current.turn, cueId: current.cue?.id ?? null };
  send({ ...start, streamId: 1 });
  send(packAudio(1, 1, 16000, Buffer.alloc(64)));
  expect(await next()).toMatchObject({ type: 'error', streamId: 1 });
  send({ ...start, streamId: 2 });
  send(packAudio(1, 0, 16000, Buffer.alloc(64)));
  send(packAudio(2, 0, 16000, Buffer.alloc(64)));
  expect(await next()).toEqual({ type: 'asr.partial', streamId: 2, text: '为什么' });
  send({ type: 'asr.finish', streamId: 2 });
  expect(await next()).toEqual({ type: 'asr.final', streamId: 2, text: '为什么要确认？' });
  const askId = act(current, { type: 'ask', text: '为什么要确认？' });
  const preview = await next();
  expect(preview).toMatchObject({ type: 'sentence', actionId: askId, index: 0, turn: current.turn + 1 });
  if (preview.type !== 'sentence') throw new Error('未预播');
  send({ type: 'tts.start', streamId: 3, cueId: preview.cue.id, turn: preview.turn, index: 0 });
  let event = await next();
  expect(event).toMatchObject({ type: 'pcm', streamId: 3, seq: 0, rate: 24000 });
  while (event.type === 'pcm') event = await next();
  expect(event).toEqual({ type: 'tts.end', streamId: 3 });
  release();
  const final = await next();
  expect(final).toMatchObject({ type: 'snapshot', actionId: askId, lesson: { turn: preview.turn, cue: { id: preview.cue.id } } });
  const [raw] = await once(connect(), 'message');
  expect(JSON.parse(raw.toString())).toEqual({ ...final, actionId: undefined });
});

it.each(['visible', 'wrong-action', 'out-of-range'])('答疑预播期间再次提问只参考本轮展示过的前缀 %s', async mode => {
  const followUp = vi.fn(demoLessonModel.reply);
  const first = '确认决定是否入账。';
  const second = '这句话尚未播出。';
  const { lesson, act, next } = await openClass({
    model: { ...demoLessonModel, async reply(input, signal, publish) {
      if (input.question !== '为什么先确认？') return followUp(input, signal);
      publish!({ title: '答疑', narration: first, board: [{ id: 'a', kind: 'note', label: '是否入账' }], citations: [] });
      publish!({ title: '答疑', narration: second, board: [{ id: 'b', kind: 'note', label: '未读要点' }], citations: [] });
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } },
  });
  act(lesson, { type: 'interrupt' });
  const paused = await next();
  if (paused.type !== 'snapshot') throw new Error('缺少暂停状态');
  const ask = act(paused.lesson, { type: 'ask', text: '为什么先确认？' });
  expect(await next()).toMatchObject({ type: 'sentence', index: 0 });
  expect(await next()).toMatchObject({ type: 'sentence', index: 1 });
  const stop = act(paused.lesson, { type: 'interrupt', preview: {
    actionId: mode === 'wrong-action' ? crypto.randomUUID() : ask, index: mode === 'out-of-range' ? 2 : 0,
  } });
  const until = async (id: string) => {
    for (;;) {
      const message = await next();
      if (message.type === 'snapshot' && message.actionId === id) return message.lesson;
      if (message.type === 'error' && message.actionId === id) throw new Error(message.message);
    }
  };
  const again = await until(stop);
  expect(again).toMatchObject({ phase: 'listening', cue: lesson.cue, step: lesson.step });
  await until(act(again, { type: 'ask', text: '刚才那句话是什么意思？' }));
  const context = followUp.mock.calls[0][0];
  if (mode === 'visible') {
    expect(context.current).toBe(first);
    expect(context.currentBoard).toEqual(['是否入账']);
    expect(context.history).toEqual([{ question: '为什么先确认？', answer: first }]);
  } else {
    expect(context.current).toEqual(lesson.cue?.narration);
    expect(context.history).toEqual([]);
  }
  expect(JSON.stringify(context)).not.toContain(second);
});

it('握手限制 Origin 和 Cookie，按登录身份归档，注销后不能继续请求合成', async () => {
  let active = true;
  const archive = vi.fn();
  const synthesize = vi.fn(demoLessonVoice.synthesize);
  const { lesson, socket, connect, next, act, send } = await openClass({
    history: { hasSources: async () => true, lesson: archive } as unknown as LearningHistory,
    authorize: async req => active && req.headers.cookie === 'session=ok' ? 'student' : false,
    voice: { ...demoLessonVoice, synthesize },
  });
  await expect(once(connect('http://example.invalid'), 'open')).rejects.toThrow();
  await expect(once(connect(undefined, ''), 'open')).rejects.toThrow();
  act(lesson, { type: 'played' });
  const second = await next();
  if (second.type !== 'snapshot') throw new Error('未更新进度');
  expect(archive).toHaveBeenLastCalledWith('student', lesson.lessonId, 2, expect.anything());
  active = false;
  const close = once(socket, 'close');
  send({ type: 'tts.start', turn: second.lesson.turn, cueId: second.lesson.cue!.id, index: 0, streamId: 1 });
  expect((await close)[0]).toBe(1008);
  expect(synthesize).not.toHaveBeenCalled();
});

it('答疑已提交但归档失败时返回带提醒的快照，下一步可保存完整进度且不重跑答疑', async () => {
  const archive = vi.fn();
  const reply = vi.fn(demoLessonModel.reply);
  const { lesson, next, act } = await openClass({
    model: { ...demoLessonModel, reply },
    history: { hasSources: async () => true, lesson: archive } as unknown as LearningHistory,
    authorize: async () => 'student',
  });
  act(lesson, { type: 'interrupt' });
  const interrupted = await next();
  if (interrupted.type !== 'snapshot') throw new Error('未打断');
  archive.mockRejectedValueOnce(new Error('private database details'));
  const actionId = act(interrupted.lesson, { type: 'ask', text: '为什么要确认？' });
  const committed = await next();
  expect(committed).toMatchObject({
    type: 'snapshot', actionId, lesson: { revision: 3, phase: 'explaining' },
    warning: '本次课堂进度尚未保存，刷新或关闭页面可能丢失进度。',
  });
  if (committed.type !== 'snapshot') throw new Error('缺少已提交的课堂快照');
  act(committed.lesson, { type: 'played' });
  const resumed = await next();
  expect(resumed).toMatchObject({ type: 'snapshot', lesson: { revision: 4, phase: 'presenting' } });
  expect(resumed).not.toHaveProperty('warning');
  expect(reply).toHaveBeenCalledTimes(1);
  expect(archive).toHaveBeenLastCalledWith('student', lesson.lessonId, 4, expect.objectContaining({
    lesson: expect.objectContaining({ history: [expect.objectContaining({ question: '为什么要确认？' })] }),
  }));
});

it('流式答疑提交后取消另一连接未结束的录音，即便服务商迟到回传也不下发旧转写', async () => {
  let asrSignal!: AbortSignal;
  let latePartial!: (value: string) => void;
  let lateFinal!: (value: string) => void;
  const { lesson, next, act, connect } = await openClass({
    model: { ...demoLessonModel, async reply(input, signal, publish) {
      const part = await demoLessonModel.reply(input, signal);
      publish!(part);
      return part;
    } },
    voice: { ...demoLessonVoice, stream: (signal, partial) => {
      asrSignal = signal;
      latePartial = partial;
      const result = new Promise<string>(resolve => { lateFinal = resolve; });
      return { result, write() { partial('录音中'); }, finish() { lateFinal('旧录音'); } };
    } },
  });
  act(lesson, { type: 'interrupt' });
  const current = await next();
  if (current.type !== 'snapshot') throw new Error('未打断');
  const other = connect();
  await once(other, 'message');
  const received: string[] = [];
  other.on('message', data => received.push(liveServerSchema.parse(JSON.parse(data.toString())).type));
  other.send(JSON.stringify({ type: 'asr.start', streamId: 1, turn: current.lesson.turn, cueId: current.lesson.cue?.id ?? null }));
  other.send(packAudio(1, 0, 16000, Buffer.alloc(64)));
  await once(other, 'message');
  expect(received).toEqual(['asr.partial']);

  const actionId = act(current.lesson, { type: 'ask', text: '为什么要确认？' });
  expect(await next()).toMatchObject({ type: 'sentence', actionId, index: 0 });
  expect(await next()).toMatchObject({ type: 'snapshot', actionId, lesson: { phase: 'explaining' } });
  expect(asrSignal.aborted).toBe(true);
  other.send(JSON.stringify({ type: 'asr.finish', streamId: 1 }));
  latePartial('迟到片段');
  lateFinal('迟到终稿');
  other.send(JSON.stringify({ type: 'ping' }));
  await vi.waitFor(() => expect(received).toContain('pong'));
  expect(received.filter(type => type.startsWith('asr.'))).toEqual(['asr.partial']);
});
