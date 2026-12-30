// @vitest-environment node
import express from 'express';
import WebSocket from 'ws';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { agentRequestSchema } from '../../shared/agent.js';
import { lessonSnapshotSchema, type LessonAction, type LessonSnapshot } from '../../shared/lesson.js';
import { wavFromPcm } from '../../shared/lessonAudio.js';
import { hashDocument } from '../agent/corpus.js';
import { demoLessonModel, type LessonModel } from '../lessons/model.js';
import { createLessonService } from '../lessons/service.js';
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

it('只为语音合成展开转置、逆和估计量的读法，讲稿与原文保持不变', async () => {
  const line = 'β̂ 要用 (XᵀX)⁻¹。残差平方和 eᵀe ≥ 0。';
  const synthesize = vi.fn(demoLessonVoice.synthesize);
  await withApi(async base => {
    const current = await begin(base);
    expect((await fetch(base + '/' + current.lessonId + '/audio' + query(current))).ok).toBe(true);
    expect(synthesize.mock.calls[0][0]).toBe('贝塔估计值 要用 X的转置与X乘积的逆矩阵。残差平方和 e的转置乘以e 大于等于 0。');
    const saved = await fetch(base + '/' + current.lessonId).then(read);
    expect(saved.cue?.narration).toBe(line);
    expect(saved.cue?.citations).toEqual(current.cue?.citations);
  }, { ...demoLessonModel, async plan(material, signal) {
    const plan = await demoLessonModel.plan(material, signal);
    plan.segments[0].narration = line;
    return plan;
  } }, { ...demoLessonVoice, synthesize });
});

it('第二段连续追问时区分主讲推导与补充板书，不发送未展示的段落和检查题', async () => {
  const reply = vi.fn<LessonModel['reply']>(async () => ({
    title: '解释第二步', narration: '把相同金额合并。',
    board: [{ kind: 'note', id: 'example', label: '两笔同额支出合并' }], citations: [],
  }));
  await withApi(async base => {
    const second = await command(base, await begin(base), played);
    const ask = async (cue: LessonSnapshot, text: string) =>
      command(base, await command(base, cue, interrupt), { type: 'ask', text });
    const first = await ask(second, '第二行为什么可以这样算？');
    const again = await ask(first, '合并是指什么？');
    const context = reply.mock.calls[0][0];
    expect(context).toMatchObject({
      current: second.cue!.narration,
      mainStep: { number: 2, title: second.cue!.title, narration: second.cue!.narration },
    });
    const board = context.mainStep!.board.join('');
    expect(board).toMatch(/a\+a.*?2a/su);
    expect(board).toContain('加法转乘法');
    expect(board.length).toBeLessThanOrEqual(1800);
    expect(board).toContain('省略');
    expect(reply.mock.calls[1][0]).toMatchObject({
      current: first.cue!.narration, currentBoard: [expect.stringContaining('同额支出')],
      mainStep: context.mainStep, history: [{ question: '第二行为什么可以这样算？', answer: first.cue!.narration }],
    });
    expect(JSON.stringify(reply.mock.calls)).not.toMatch(/未来板书|未发布问题|隐藏判分依据/u);
    expect((await command(base, again, played)).cue).toEqual(second.cue);
  }, { ...demoLessonModel, reply, async plan(material, signal) {
    const plan = await demoLessonModel.plan(material, signal);
    plan.segments[1].board = [
      { kind: 'derivation', id: 'calc', label: '合计', steps: [
        { latex: 's=a+a', reason: '两笔支出' }, { latex: 's=2a', reason: '加法转乘法' },
      ] },
      { kind: 'table', id: 'table', label: '详细记录', headers: ['项目', '金额'],
        rows: Array.from({ length: 8 }, () => ['甲'.repeat(160), '乙'.repeat(160)]) },
    ];
    plan.segments[2].board = [{ kind: 'note', id: 'later', label: '未来板书' }];
    plan.check = { prompt: '未发布问题', criterion: '隐藏判分依据' };
    return plan;
  } });
});

it('补讲中连续追问带上刚才的错答，无复查题泄露，复查时追问仍回到同一题', async () => {
  const reply = vi.fn(demoLessonModel.reply);
  const grade = vi.fn(demoLessonModel.grade);
  await withApi(async base => {
    let check = await begin(base);
    while (check.phase === 'presenting') check = await command(base, check, played);
    const answer = '确认，因为已经购买';
    const feedback = await command(base, check, { type: 'answer', text: answer });
    const lastReview = { question: check.question, answer, feedback: feedback.cue!.narration };
    const paused = await command(base, feedback, interrupt);
    const first = await command(base, paused, { type: 'ask', text: '我刚才错在哪里？' });
    const interrupted = await command(base, first, interrupt);
    expect(interrupted.question).toBeNull();
    const again = await command(base, interrupted, { type: 'ask', text: '能再举例吗？' });
    const next = await command(base, again, played);
    expect(next.question).toBeTruthy();
    expect(next.question).not.toBe(check.question);
    for (const [context] of reply.mock.calls) {
      expect(context).toMatchObject({ lastReview });
      expect(context.activeCheck).toBeUndefined();
      expect(context).not.toHaveProperty('criterion');
      expect(JSON.stringify(context)).not.toContain(next.question);
    }
    const clarification = await command(base, await command(base, next, interrupt), { type: 'ask', text: '这题问什么？' });
    expect(reply.mock.calls[2][0]).toMatchObject({ lastReview, activeCheck: next.question });
    const same = await command(base, clarification, played);
    expect(same.cue).toEqual(next.cue);
    const corrected = await command(base, same, { type: 'answer', text: '计量，因为在决定金额' });
    expect(grade.mock.calls[1][0]).toMatchObject({ lastReview, question: next.question });
    expect((await command(base, corrected, played)).outcome).toBe('understood');
  }, { ...demoLessonModel, reply, grade });
});

it('恢复旧版补讲存档时不把尚未展示的复查题当作原题', async () => {
  const reply = vi.fn(demoLessonModel.reply);
  const service = createLessonService({ ...demoLessonModel, reply }, () => () => {}, 'demo');
  const signal = new AbortController().signal;
  let current = await service.start(agentRequestSchema.parse(input), signal);
  const send = async (action: LessonAction['action']) => {
    current = await service.send(current.lessonId, { actionId: crypto.randomUUID(), turn: current.turn,
      cueId: current.cue?.id ?? null, action }, signal);
  };
  while (current.phase === 'presenting') await send(played);
  await send({ type: 'answer', text: '确认' });
  const saved = structuredClone(service.checkpoint(current.lessonId));
  saved.lesson.returnTo = 'question';
  delete saved.lesson.lastReview;
  current = await service.start(saved.input, signal, saved.lesson);
  await send(interrupt);
  await send({ type: 'ask', text: '能换个例子吗？' });
  expect(reply.mock.calls[0][0].activeCheck).toBeUndefined();
  expect(reply.mock.calls[0][0].lastReview).toBeUndefined();
  await send(interrupt);
  expect(current.question).toBeNull();
  await send({ type: 'resume' });
  await send(played);
  expect(current.question).toBe(saved.lesson.check!.prompt);
});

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
    expect(reply.mock.calls[0][0]).toMatchObject({ current: lesson.question, activeCheck: lesson.question });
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
