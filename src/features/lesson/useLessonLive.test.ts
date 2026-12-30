import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { LessonCue, LessonSnapshot } from '../../../shared/lesson';
import { lessonSentences } from '../../../shared/lessonAudio';
import { useLesson } from './useLesson';
import { startLesson } from './lessonApi';
import { createLessonPlayer } from './lessonMedia';
import { createLiveClass, type LiveClass } from './liveClass';
import { boardAtSentence } from './lessonPlayback';
import type { PlayStream } from './pcmPlayer';

vi.mock('../../utils/agentInput', () => ({ createAgentInput: async (primaryDocumentId: string) => ({ primaryDocumentId }) }));
vi.mock('./lessonApi', () => ({ startLesson: vi.fn(), lessonAction: vi.fn(async () => {}) }));
vi.mock('./lessonMedia', () => ({ createLessonPlayer: vi.fn() }));
vi.mock('./liveClass', () => ({ createLiveClass: vi.fn() }));

const main: LessonSnapshot = {
  lessonId: crypto.randomUUID(), title: 'OLS', phase: 'presenting', step: 2, total: 3, turn: 1, revision: 1,
  voice: 'demo', realtime: true, limitations: [], question: null, outcome: null, latestAnswer: null, lastPlayedId: 'two',
  cue: { id: 'three', kind: 'main', title: '推导', narration: '先写出目标函数。再求导。', citations: [],
    board: [{ kind: 'derivation', id: 'd', label: '推导', steps: [
      { latex: 'y=x^2', reason: '目标函数' }, { latex: '2x=0', reason: '求导' },
    ] }] },
};
const paused: LessonSnapshot = { ...main, phase: 'listening', turn: 2, revision: 2 };
const first: LessonCue = { id: 'reply-3', kind: 'reply', title: '答疑', narration: '先找到驻点。',
  citations: [], board: [{ id: 'a', kind: 'note', label: '驻点' }] };
const second: LessonCue = { ...first, narration: '再验证最小值。', board: [{ id: 'b', kind: 'note', label: '最小值' }] };
const answer: LessonSnapshot = { ...main, turn: 3, revision: 3, phase: 'explaining',
  cue: { ...first, speechParts: [first.narration, second.narration], narration: first.narration + second.narration,
    board: [...first.board, ...second.board] } };

async function begin() {
  vi.mocked(startLesson).mockResolvedValue(main);
  const playStream = vi.fn<PlayStream>().mockResolvedValue(undefined);
  const discard = vi.fn();
  vi.mocked(createLessonPlayer).mockReturnValue({
    context: { resume: async () => {} } as AudioContext, play: vi.fn(), stop: vi.fn(), close: vi.fn(), playStream, discard,
  });
  const command = vi.fn<LiveClass['command']>();
  let resolve!: (value: LessonSnapshot) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<LessonSnapshot>((ok, fail) => { resolve = ok; reject = fail; });
  const pending = { resolve, reject };
  command.mockResolvedValueOnce(paused).mockReturnValueOnce(promise);
  vi.mocked(createLiveClass).mockReturnValue({ ready: () => true, command, audio: vi.fn(), transcript: vi.fn(), close: vi.fn() });
  const hook = renderHook(() => useLesson('ols', []));
  const { result } = hook;
  await act(async () => { await result.current.begin('最小值'); await result.current.toggleAudio(); });
  act(() => playStream.mock.calls[0][2](0, 0));
  await act(async () => { void result.current.sendText('为什么求导？', false); });
  const [, , signal, publish] = command.mock.calls[1];
  const actionId = crypto.randomUUID();
  const emit = (cue: LessonCue, turn: number, index: number) => publish(cue, turn, index, actionId);
  act(() => emit(first, 3, 0));
  const [, count, started, ended] = playStream.mock.calls[1];
  if (typeof count !== 'function') throw new Error('缺少动态分句队列');
  act(() => started(0, 0));
  return { ...hook, command, pending, signal, count, emit, started, ended, playStream, discard, actionId };
}

it('预播只显示实际开始的句子，整次答疑提交后也要等最后一个音源结束才推进', async () => {
  const { result, pending, signal, count, emit, started, ended, command, playStream } = await begin();
  expect(result.current.displayed?.board).toEqual(first.board);
  expect(result.current.presented).toHaveLength(1);
  const more = count(1, signal);
  act(() => emit(second, 3, 1));
  expect(await more).toBe(true);
  expect(result.current.displayed?.board).toEqual(first.board);
  const done = count(2, signal);
  await act(async () => { pending.resolve(answer); });
  expect(await done).toBe(false);
  expect(result.current.presented).toHaveLength(2);
  expect(boardAtSentence(result.current.displayed!, result.current.sentenceIndex)).toEqual(first.board);
  expect(playStream).toHaveBeenCalledTimes(2);
  expect(command).toHaveBeenCalledTimes(2);
  act(() => started(1, 1.25));
  expect(boardAtSentence(result.current.displayed!, result.current.sentenceIndex)).toEqual(answer.cue!.board);
  command.mockResolvedValueOnce({ ...main, turn: 4, revision: 4 });
  await act(async () => { ended(); ended(); });
  expect(command.mock.calls.map(c => c[1].type)).toEqual(['interrupt', 'ask', 'played']);
  expect(result.current.lesson?.step).toBe(2);
});

it('在首句预播中再插话，冻结板书，旧音源、旧分句和迟到的终稿均不能确认播放', async () => {
  const { result, pending, signal, emit, started, ended, command, discard, actionId } = await begin();
  act(() => emit(second, 3, 1));
  command.mockResolvedValueOnce({ ...paused, turn: 3, revision: 3 });
  await act(async () => { await result.current.act({ type: 'interrupt' }); });
  expect(signal.aborted).toBe(true);
  expect(command.mock.calls[2][1]).toEqual({ type: 'interrupt', preview: { actionId, index: 0 } });
  await act(async () => { emit(second, 3, 1); started(1, 1); ended(); pending.resolve(answer); });
  expect(result.current.displayed?.board).toEqual(first.board);
  expect(result.current.presented).toHaveLength(1);
  expect(result.current.lesson?.phase).toBe('listening');
  expect(command.mock.calls.map(c => c[1].type)).toEqual(['interrupt', 'ask', 'interrupt']);
  expect(discard).toHaveBeenCalledOnce();
});

it('后续分句未通过校验会恢复原段落，不能把半份答疑保存在历史里', async () => {
  const { result, pending, ended, command, discard } = await begin();
  await act(async () => { pending.reject(new Error('引文错误')); });
  act(ended);
  expect(result.current.error).toContain('引文错误');
  expect(result.current.displayed).toEqual(main.cue);
  expect(result.current.presented).toHaveLength(1);
  expect(command).toHaveBeenCalledTimes(2);
  expect(discard).toHaveBeenCalledOnce();
});

it('断线后按新快照恢复，不自动付费重播，较旧快照不倒退', async () => {
  const { result, pending, ended, command, playStream } = await begin();
  const [, sync, status] = vi.mocked(createLiveClass).mock.lastCall!;
  await act(async () => { status('reconnecting'); pending.reject(new Error('连接中断')); });
  act(() => { sync(answer); status('ready'); sync(paused); ended(); });
  expect(result.current.lesson).toEqual(answer);
  expect(result.current.displayed).toEqual(answer.cue);
  expect(result.current.audioEnabled).toBe(false);
  expect(result.current.audioPaused).toBe(true);
  expect(playStream).toHaveBeenCalledTimes(2);
  expect(command).toHaveBeenCalledTimes(2);
});

it('已中止的预播不会阻止重新开启声音后播放终稿', async () => {
  const { result, pending, emit, playStream } = await begin();
  await act(async () => { await result.current.toggleAudio(); await result.current.toggleAudio(); });
  await act(async () => { emit(second, 3, 1); pending.resolve(answer); });
  expect(playStream).toHaveBeenCalledTimes(3);
  expect(playStream.mock.lastCall![1]).toBe(2);
});

it('分句保留小数和引号，板书按播放进度展示推导，文字模式展示完整内容', () => {
  const narration = '显著性水平为 0.05。请回答“是否拒绝？”最后检查。';
  expect(lessonSentences({ narration })).toEqual(['显著性水平为 0.05。', '请回答“是否拒绝？”', '最后检查。']);
  expect(boardAtSentence(main.cue!, 0)[0]).toMatchObject({ steps: [{ latex: 'y=x^2', reason: '目标函数' }] });
  expect(boardAtSentence(main.cue!, 1)).toEqual(main.cue!.board);
  expect(boardAtSentence(main.cue!, null)).toEqual(main.cue!.board);
});
