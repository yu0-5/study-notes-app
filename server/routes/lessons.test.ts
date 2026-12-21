// @vitest-environment node
import express from 'express';
import WebSocket from 'ws';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { lessonSnapshotSchema, type LessonAction, type LessonSnapshot } from '../../shared/lesson.js';
import { wavFromPcm } from '../../shared/lessonAudio.js';
import { hashDocument } from '../agent/corpus.js';
import { demoLessonModel, type LessonModel } from '../lessons/model.js';
import { jsonBodyParser } from '../middleware/jsonBody.js';
import { demoLessonVoice } from '../voice/lessonVoice.js';
import { demoDocuments } from '../../src/data/demoDocuments.js';
import { createLessonRouter } from './lessons.js';

const doc = demoDocuments[0];
const input = { requestId: crypto.randomUUID(), taskType: 'study_materials', goal: '讲解会计确认、计量和传递',
  primaryDocumentId: doc.id, documents: [{ id: doc.id, title: doc.title, format: doc.format,
    normalizedContent: doc.content, contentHash: hashDocument(doc.content) }] };
const json = (value: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
async function withApi(test: (base: string, locked: () => boolean) => Promise<void>, model = demoLessonModel, voice = demoLessonVoice) {
  let busy = false;
  const app = express();
  const router = createLessonRouter({ model, voice, acquire: () => {
    if (busy) return null;
    busy = true;
    return () => { busy = false; };
  } });
  app.use(jsonBodyParser, router);
  const server = createServer(app).listen(0, '127.0.0.1');
  router.attachSpeech(server);
  await once(server, 'listening');
  try { await test('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/lessons', () => busy); }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}

async function read(response: Response) {
  const data = await response.json();
  expect(response.ok, JSON.stringify(data)).toBe(true);
  return lessonSnapshotSchema.parse(data);
}
const begin = (base: string) => fetch(base, json(input)).then(read);
function command(base: string, lesson: LessonSnapshot, action: LessonAction['action'], actionId = crypto.randomUUID()) {
  return fetch(base + '/' + lesson.lessonId + '/actions', json({ actionId, turn: lesson.turn, cueId: lesson.cue?.id ?? null, action })).then(read);
}
const played = { type: 'played' } as const;
const interrupt = { type: 'interrupt' } as const;
const query = (lesson: LessonSnapshot) => '?turn=' + lesson.turn + '&cue=' + (lesson.cue?.id ?? '');

it('伪造高亮必须修正，打断冻结推导，答疑结束后恢复第二段和同一条引文', async () => {
  const model: LessonModel = {
    ...demoLessonModel,
    async plan(material, signal) {
      const plan = await demoLessonModel.plan(material, signal);
      const segment = plan.segments[1];
      segment.board = [{ kind:'derivation', id:'steps', label:'代入', steps:[{ latex:'x=1',reason:'示例' }] },
        { kind:'highlight', id:'source', label:'原句', quote:material.correction ? segment.citations[0].quote : '伪造原文' }];
      return plan;
    },
    async reply() {
      return { title:'回答', narration:'解释', board:[{kind:'note',id:'new',label:'补充'}], citations:[] };
    },
  };
  const plan = vi.spyOn(model,'plan');
  await withApi(async base => {
    const second = await command(base,await begin(base),played);
    expect(plan).toHaveBeenCalledTimes(2);
    expect(plan.mock.calls[1][0].correction).toContain('高亮');
    expect(second.cue?.board[0].kind).toBe('derivation');
    const paused = await command(base,second,interrupt);
    expect(paused.cue).toEqual(second.cue);
    const reply = await command(base,paused,{type:'ask',text:'为什么？'});
    expect(reply.cue?.board[0].label).toBe('补充');
    const resumed = await command(base,reply,played);
    expect(resumed.cue).toEqual(second.cue);
    expect(resumed.step).toBe(1);
  },model);
});

it('WebSocket 校验课堂回合，流式返回字幕，停止后取消识别并丢弃迟到结果', async () => {
  const signals: AbortSignal[] = [];
  await withApi(async (base, locked) => {
    const initial = await begin(base);
    const paused = await command(base, initial, interrupt);
    const connect = (lesson: LessonSnapshot) => new WebSocket(base.replace('http:', 'ws:') + '/' +
      lesson.lessonId + '/speech' + query(lesson), { origin: new URL(base).origin });
    const message = async (ws: WebSocket) => JSON.parse((await once(ws, 'message'))[0].toString());
    const stale = connect(initial);
    expect(await message(stale)).toMatchObject({ type: 'error' });
    expect(signals).toHaveLength(0);
    const ws = connect(paused);
    await once(ws, 'open');
    ws.send(Buffer.alloc(6400));
    expect(await message(ws)).toEqual({ type: 'partial', text: '为什么' });
    expect(locked()).toBe(false);
    ws.send('finish');
    expect(await message(ws)).toEqual({ type: 'final', text: '为什么要计量' });
    const next = await command(base, paused, interrupt);
    const late = connect(next);
    await once(late, 'open');
    late.send(Buffer.alloc(6400));
    expect(await message(late)).toMatchObject({ type: 'partial' });
    const cancelled = message(late);
    await command(base, next, { type: 'stop' });
    expect(await cancelled).toMatchObject({ type: 'error' });
    expect(signals.at(-1)?.aborted).toBe(true);
  }, demoLessonModel, { ...demoLessonVoice, stream(signal, partial) {
    signals.push(signal);
    let finish!: () => void;
    const result = new Promise<string>(resolve => {
      finish = () => resolve('为什么要计量');
      signal.addEventListener('abort', () => resolve('迟到'));
    });
    return { result, finish, write: () => partial('为什么') };
  } });
});

it('有真实原文引用，仅确认最后一次有效播放后才出题，重复动作只前进一步', async () => {
  await withApi(async (base, locked) => {
    const initial = await begin(base);
    expect(locked()).toBe(false);
    expect(initial.cue?.citations[0].evidence.text).toContain('可理解、可比较的信息');
    const actionId = crypto.randomUUID();
    const [second, duplicate] = await Promise.all([command(base, initial, played, actionId), command(base, initial, played, actionId)]);
    expect(duplicate).toEqual(second);
    expect(second).toMatchObject({ phase: 'presenting', step: 1, question: null });
    const last = await command(base, second, played);
    const audio = await fetch(base + '/' + last.lessonId + '/audio' + query(last));
    expect(audio.headers.get('content-type')).toContain('audio/wav');
    expect(Buffer.from(await audio.arrayBuffer()).toString('ascii', 0, 4)).toBe('RIFF');
    expect((await fetch(base + '/' + last.lessonId).then(read)).question).toBeNull();
    const pause = await command(base, last, interrupt);
    expect(await command(base, last, played)).toEqual(pause);
    const oldAudio = await fetch(base + '/' + last.lessonId + '/audio' + query(last));
    expect(oldAudio.status).toBe(409);
    expect(await command(base, pause, played)).toEqual(pause);

    const wav = wavFromPcm(new Uint8Array(1000), 16000);
    const transcript = await fetch(base + '/' + pause.lessonId + '/transcript' + query(pause), {
      method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav,
    });
    expect(await transcript.json()).toEqual({ text: '能换个例子说说现在这一步吗？' });
    const reply = await command(base, pause, { type: 'ask', text: '给我举个例子' });
    expect(reply.cue?.kind).toBe('reply');
    const resumed = await command(base, reply, played);
    expect(resumed.cue?.id).toBe(last.cue?.id);
    const check = await command(base, resumed, played);
    expect(check).toMatchObject({ phase: 'checking', cue: { kind: 'question' } });
    expect(check.question).toContain('设备');
    expect(check).not.toHaveProperty('criterion');
    expect(await command(base, resumed, played)).toEqual(check);
    const feedback = await command(base, check, { type: 'answer', text: '属于确认，因为要记录' });
    expect(feedback.latestAnswer?.verdict).toBe('needs_practice');
    expect(feedback.cue?.narration).toContain('原材料');
    const followUp = await command(base, feedback, played);
    expect(followUp.question).toContain('原材料');
    const correct = await command(base, followUp, { type: 'answer', text: '这是计量，因为在决定记录金额' });
    expect(await command(base, correct, played)).toMatchObject({ phase: 'completed', outcome: 'understood' });
    expect(locked()).toBe(false);
  });
});

it('检查题已播放后追问仍使用题干，暂停补讲或最终反馈不能提前进入下一步', async () => {
  const reply = vi.fn(demoLessonModel.reply);
  await withApi(async base => {
    let lesson = await begin(base);
    while (lesson.phase === 'presenting') lesson = await command(base, lesson, played);
    const paused = await command(base, await command(base, lesson, played), interrupt);
    const clarification = await command(base, paused, { type: 'ask', text: '这题问什么？' });
    expect(reply.mock.calls[0][0].current).toBe(lesson.question);
    const resume = (cue: LessonSnapshot) => command(base, cue, interrupt).then(s => command(base, s, { type: 'resume' }));
    const resumed = await resume(clarification);
    expect(resumed.cue).toEqual(clarification.cue);
    const check = await command(base, resumed, played);
    const feedback = await command(base, check, { type: 'answer', text: '确认' });
    const corrected = await resume(feedback);
    expect(corrected).toMatchObject({ cue: feedback.cue, question: null, phase: 'explaining' });
    const next = await command(base, corrected, played);
    const success = await command(base, next, { type: 'answer', text: '计量，决定记录多少钱' });
    const last = await resume(success);
    expect(last).toMatchObject({ phase: 'explaining', cue: success.cue });
    expect(await command(base, last, played)).toMatchObject({ outcome: 'understood', phase: 'completed' });
  }, { ...demoLessonModel, reply });
});

it('连续插话取消旧模型，课堂停止后忽略迟到结果和播放确认', async () => {
  let oldResolve: ((value: Awaited<ReturnType<LessonModel['reply']>>) => void) | undefined;
  let oldSignal: AbortSignal | undefined;
  const model: LessonModel = { ...demoLessonModel, reply: async (input, signal) => {
    if (input.question === '旧问题') {
      oldSignal = signal;
      return new Promise(resolve => { oldResolve = resolve; });
    }
    return demoLessonModel.reply(input, signal);
  } };
  await withApi(async (base, locked) => {
    const first = await begin(base);
    const pause = await command(base, first, interrupt);
    const pending = command(base, pause, { type: 'ask', text: '旧问题' });
    await vi.waitFor(() => expect(oldResolve).toBeTypeOf('function'));
    const newer = await command(base, pause, interrupt);
    expect(oldSignal?.aborted).toBe(true);
    await pending;
    expect(locked()).toBe(false);
    const asked = await command(base, newer, { type: 'ask', text: '新问题' });
    expect(asked.phase).toBe('explaining');
    const stopped = await command(base, asked, { type: 'stop' });
    oldResolve?.({ title: '旧结果', narration: '这条内容不能出现', board: [], citations: [] });
    expect(await command(base, asked, played)).toEqual(stopped);
    expect(await fetch(base + '/' + asked.lessonId).then(read)).toMatchObject({ phase: 'stopped', cue: null });
  }, model);
});

it('PDF 康熙部首按汉字检索，引用回到未经改写的页内原文', async () => {
  const normalizedContent = '⼈均存款与⼈均收⼊之间的关系式 St=α+βYt+μ';
  const documents = [{ ...input.documents[0], format: 'pdf', firstPage: 7,
    normalizedContent, contentHash: hashDocument('pdf:7:' + normalizedContent) }];
  await withApi(async base => {
    const lesson = await fetch(base, json({ ...input, documents, goal: '人均收入' })).then(read);
    expect(lesson.cue?.citations[0]).toMatchObject({ quote: '⼈均收⼊', evidence: { page: 7 } });
  }, { ...demoLessonModel, async plan(material, signal) {
    expect(material.weakMatch).toBe(false);
    const plan = await demoLessonModel.plan(material, signal);
    plan.segments[0].citations[0].quote = '人均收入';
    return plan;
  } });
});

it('非法引文向模型回传校验错误，校验成功前无法产生课堂', async () => {
  const observed: (string | undefined)[] = [];
  await withApi(async (base, locked) => {
    const broken = await fetch(base, json(input));
    expect(broken.status).toBe(502);
    expect(await broken.json()).toMatchObject({ message: expect.stringContaining('引用与原文不一致') });
    expect(observed).toEqual([undefined, expect.stringContaining('引用与原文不一致')]);
    expect(locked()).toBe(false);
  }, { ...demoLessonModel, async plan(material, signal) {
    observed.push(material.correction);
    const plan = await demoLessonModel.plan(material, signal);
    plan.segments[0].citations[0].quote = '不在资料里的原文';
    return plan;
  } });
});
