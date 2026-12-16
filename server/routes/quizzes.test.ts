// @vitest-environment node
import { once } from 'node:events';
import express from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import { gradeResult, quizPaper, recordMistakes, score, type QuizRequest } from '../../shared/quiz.js';
import { versionText } from '../../shared/pdf.js';
import { hashDocument } from '../agent/corpus.js';
import { deepSeekQuiz, generateQuiz, quizSources, type QuizModel } from '../services/quiz.js';
import { createQuizRouter } from './quizzes.js';

const text = 'TCP 通过拥塞窗口控制在途数据。';
const input: QuizRequest = { document: { id: 'a', title: '讲义', format: 'pdf', firstPage: 6,
  normalizedContent: text, contentHash: hashDocument(versionText(text, 6)) }, focus: 'TCP', count: 3 };
const q = { stem: 'TCP 通过什么控制在途数据？', options: ['拥塞窗口', 'IP', '域名', '端口'],
  answer: 'A', quote: '拥塞窗口', source: 1, explanation: '依据原文' };
const model: QuizModel = async name => name === 'submit_quiz' ? { questions: [q] } : { answers: ['A'] };
const servers: ReturnType<ReturnType<typeof express>['listen']>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) { server.closeAllConnections(); server.close(); }
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
});

async function start(overrides: Partial<Parameters<typeof createQuizRouter>[0]> = {}) {
  const app = express();
  app.use(express.json(), createQuizRouter({ acquire: () => () => {}, model, ...overrides }));
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('测试端口不可用');
  return (body: unknown, path = '', signal?: AbortSignal) => fetch('http://127.0.0.1:' + address.port + '/api/quizzes' + path,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
}

it('仅交付可验证的题目，独立作答不泄露答案键、引文或解析', async () => {
  const items = [q, q, { ...q, stem: '重复选项', options: ['a', 'a', 'b', 'c'] },
    { ...q, stem: '伪造', quote: '不存在' }, { ...q, stem: '无原文', source: 2 }];
  const results = await generateQuiz(input, quizSources(input), new AbortController().signal, async (name, _, data) => {
    if (name === 'submit_quiz') return { questions: items };
    expect(data).toEqual([{ stem: q.stem, options: q.options, text }]);
    return { answers: ['A'] };
  });
  expect(results).toHaveLength(1);
  expect(results[0].evidence.page).toBe(6);
});

it.each(['?', 'D'])('答案歧义或不一致时拒绝交付 %s', async letter => {
  const post = await start({ model: async name => name === 'submit_quiz' ? { questions: [q] } : { answers: [letter] } });
  expect((await post(input)).status).toBe(422);
});

it('交卷前隐藏答案，交卷后可重复获取同一成绩，拒绝改答', async () => {
  const post = await start();
  const paper = quizPaper.parse(await (await post(input)).json());
  expect(paper.questions).toEqual([{ stem: q.stem, options: q.options }]);
  const data = { id: paper.id, answers: ['B'] };
  expect((await post({ ...data, answers: ['B', 'A'] }, '/grade')).status).toBe(400);
  expect((await post({ ...data, correct: 1 }, '/grade')).status).toBe(400);
  const result = gradeResult.parse(await (await post(data, '/grade')).json());
  expect(result.correct).toBe(0);
  expect(result.questions[0].answer).toBe('A');
  expect(score(result.questions, ['A'])).toBe(1);
  expect(await (await post(data, '/grade')).json()).toEqual(result);
  expect((await post({ ...data, answers: ['A'] }, '/grade')).status).toBe(409);
  const mistakes = recordMistakes([], result.questions, ['B']);
  expect(recordMistakes(mistakes, result.questions, ['C'])).toHaveLength(1);
  expect(recordMistakes([], result.questions, ['A'])).toEqual([]);
});

it('超时清理试卷，旧编号无法判分', async () => {
  let time = 1;
  const post = await start({ now: () => time });
  const { id } = quizPaper.parse(await (await post(input)).json());
  time += 7200000;
  expect((await post({ id, answers: ['A'] }, '/grade')).status).toBe(410);
});

it('无效页码、超出题量、伪造哈希和并发占用均不会调用模型', async () => {
  const mock = vi.fn(model);
  const post = await start({ acquire: () => null, model: mock });
  expect((await post({ ...input, count: 9 })).status).toBe(400);
  expect((await post({ ...input, document: { ...input.document, firstPage: 7 } })).status).toBe(400);
  expect((await post({ ...input, document: { ...input.document, firstPage: -1 } })).status).toBe(400);
  expect((await post(input)).status).toBe(409);
  expect(mock).not.toHaveBeenCalled();
});

it('断开请求释放任务锁，即使模型没有响应', async () => {
  const release = vi.fn();
  const stalled = vi.fn<QuizModel>(() => new Promise(() => {}));
  const post = await start({ acquire: () => release, model: stalled });
  const control = new AbortController();
  const request = post(input, '', control.signal);
  await vi.waitFor(() => expect(stalled).toHaveBeenCalled());
  control.abort();
  await expect(request).rejects.toThrow();
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
});

it('真实适配器强制指定工具且聚合模型流，不访问付费 API', async () => {
  vi.stubEnv('MODEL_API_KEY', 'fake'); vi.stubEnv('MODEL_NAME', 'deepseek-flash');
  vi.stubEnv('MODEL_BASE_URL', 'https://api.deepseek.com');
  const frame = { model: 'test', choices: [{ index: 0, delta: { tool_calls: [
    { id: 't', index: 0, type: 'function', function: { name: 'submit_quiz', arguments: JSON.stringify({ questions: [q] }) } },
  ] }, finish_reason: 'tool_calls' }] };
  vi.stubGlobal('fetch', vi.fn(async () => new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } })));
  expect(await deepSeekQuiz('submit_quiz', '出题', {}, new AbortController().signal)).toEqual({ questions: [q] });
  const request = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(request.tool_choice.function.name).toBe('submit_quiz');
  expect(request.tools).toHaveLength(1);
});
