import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { LessonSnapshot } from '../../../shared/lesson';
import { useLesson } from './useLesson';
import { lessonAction, startLesson, streamTranscript } from './lessonApi';
import { createLessonPlayer, startLessonMic } from './lessonMedia';

vi.mock('../../utils/agentInput', () => ({ createAgentInput: async (primaryDocumentId: string) => ({ primaryDocumentId }) }));
vi.mock('./lessonApi', () => ({ startLesson: vi.fn(), lessonAction: vi.fn(), streamTranscript: vi.fn() }));
vi.mock('./lessonMedia', () => ({
  startLessonMic: vi.fn(), createLessonPlayer: vi.fn(), isPlaybackEcho: () => false,
}));

function teaching() {
  const lesson: LessonSnapshot = {
    lessonId: crypto.randomUUID(), title: 'OLS', phase: 'presenting', step: 1, total: 3, turn: 1, revision: 2,
    voice: 'demo', limitations: [], question: null, outcome: null, latestAnswer: null, lastPlayedId: 'one',
    cue: { id: 'two', kind: 'main', title: '推导', narration: '求导', citations: [], board: [{ kind: 'note', id: 'b', label: '推导' }] },
  };
  vi.mocked(startLesson).mockResolvedValue(lesson);
  vi.mocked(lessonAction).mockResolvedValue({ ...lesson, phase: 'stopped', revision: 3, cue: null });
  const play = vi.fn<ReturnType<typeof createLessonPlayer>['play']>().mockResolvedValue(undefined);
  const player = { context: { resume: async () => {} } as AudioContext, close: vi.fn(), stop: vi.fn(), play };
  vi.mocked(createLessonPlayer).mockReturnValue(player);
  const hook = renderHook((visible: boolean) => useLesson('ols', [], visible), { initialProps: true });
  return { ...hook, lesson, player };
}

it('切到笔记立即停声并关闭麦克风，返回课堂仍是同一段，显式续播之前不推进', async () => {
  const { result, rerender, lesson, player, unmount } = teaching();
  await act(async () => { await result.current.begin('原理'); await result.current.toggleAudio(); await result.current.toggleMic(); });
  const [, signal, mic] = vi.mocked(startLessonMic).mock.calls[0];
  const [, start, end] = player.play.mock.calls[0];
  act(start);
  expect(result.current.playback).toBe('playing');
  rerender(false);
  expect(player.stop).toHaveBeenCalled();
  expect(signal.aborted).toBe(true);
  expect(result.current.micState).toBe('off');
  expect(result.current.playback).toBe('idle');
  expect(result.current.audioEnabled).toBe(false);
  expect(mic.start()).toBe(false);
  rerender(true);
  act(() => { start(); end(); });
  expect(result.current.lesson).toEqual(lesson);
  expect(result.current.displayed).toEqual(lesson.cue);
  expect(result.current.audioPaused).toBe(true);
  expect(lessonAction).not.toHaveBeenCalled();
  expect(player.play).toHaveBeenCalledTimes(1);
  await act(async () => { await result.current.toggleAudio(); });
  expect(player.play).toHaveBeenCalledTimes(2);
  expect(player.play.mock.calls[1][3]).toBe(player.play.mock.calls[0][3]);
  act(() => { player.play.mock.calls[1][1](); end(); });
  expect(result.current.presented).toHaveLength(1);
  expect(lessonAction).not.toHaveBeenCalled();
  unmount();
});

it('切走时保留已提交的文字插话，后台回复不播放也不覆盖板书，返回后显示答疑', async () => {
  const { result, rerender, lesson, player, unmount } = teaching();
  const paused: LessonSnapshot = { ...lesson, phase: 'listening', revision: 3, turn: 2 };
  const reply: LessonSnapshot = { ...lesson, phase: 'explaining', revision: 4, turn: 3,
    cue: { id: 'reply-3', kind: 'reply', title: '答疑', narration: '因为是最小值', citations: [], board: [] } };
  let finish!: (value: LessonSnapshot) => void;
  const pending = new Promise<LessonSnapshot>(resolve => { finish = resolve; });
  vi.mocked(lessonAction).mockResolvedValueOnce(paused).mockReturnValueOnce(pending);
  await act(async () => { await result.current.begin('原理'); await result.current.toggleAudio(); });
  await act(async () => { void result.current.sendText('为什么求导？', false); });
  expect(result.current.busy).toBe('ask');
  rerender(false);
  await act(async () => { finish(reply); });
  expect(result.current.displayed).toEqual(lesson.cue);
  rerender(true);
  expect(result.current.displayed).toEqual(reply.cue);
  expect(result.current.utterance).toBe('为什么求导？');
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(vi.mocked(lessonAction).mock.calls.map(call => call[1].type)).toEqual(['interrupt', 'ask']);
  unmount();
});

it('开启声音的权限检查迟到时，不会在页面切回后偷偷播放', async () => {
  const { result, rerender, player, unmount } = teaching();
  let finish!: () => void;
  player.context.resume = () => new Promise(resolve => { finish = resolve; });
  await act(async () => { await result.current.begin('原理'); void result.current.toggleAudio(); });
  rerender(false);
  rerender(true);
  await act(async () => finish());
  expect(player.play).not.toHaveBeenCalled();
  expect(result.current.audioEnabled).toBe(false);
  unmount();
});

it('隐藏页面期间关闭进行中的语音识别，提示未提交并忽略过期转写', async () => {
  const { result, lesson, unmount } = teaching();
  vi.mocked(lessonAction).mockResolvedValueOnce({ ...lesson, phase: 'listening', turn: 2, revision: 3 });
  let finish!: (text: string) => void;
  vi.mocked(streamTranscript).mockReturnValueOnce({
    result: new Promise(resolve => { finish = resolve; }), write: vi.fn(), finish: vi.fn(),
  });
  await act(async () => { await result.current.begin('原理'); await result.current.toggleMic(); });
  const mic = vi.mocked(startLessonMic).mock.calls[0][2];
  await act(async () => { mic.start(); mic.end(); });
  const [, signal] = vi.mocked(streamTranscript).mock.calls[0];
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(signal.aborted).toBe(true);
  expect(result.current.error).toContain('没有提交');
  visibility.mockReturnValue('visible');
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await act(async () => finish('旧的追问'));
  expect(result.current.micState).toBe('off');
  expect(result.current.lesson?.phase).toBe('listening');
  expect(lessonAction).toHaveBeenCalledTimes(1);
  unmount();
});

it('等待打断确认时，迟到的音频开始和结束回调不能更新板书或推进课堂', async () => {
  const first: LessonSnapshot = {
    lessonId:crypto.randomUUID(), title:'OLS', phase:'presenting', step:0, total:3, turn:1, revision:1,
    voice:'demo', limitations:[], question:null, outcome:null, latestAnswer:null, lastPlayedId:null,
    cue:{id:'one',kind:'main',title:'原式',narration:'开始',citations:[],board:[{kind:'note',id:'a',label:'原式'}]},
  };
  const second: LessonSnapshot = {...first, step:1, revision:2,
    cue:{id:'two',kind:'main',title:'推导',narration:'求导',citations:[],board:[{kind:'note',id:'b',label:'推导'}]}};
  vi.mocked(startLesson).mockResolvedValue(first);
  let resolve!: (value: LessonSnapshot) => void;
  const pending = new Promise<LessonSnapshot>(done => { resolve = done; });
  vi.mocked(lessonAction).mockImplementation(async (_,action) => action.type === 'interrupt' ? pending : second);
  const play = vi.fn<ReturnType<typeof createLessonPlayer>['play']>().mockResolvedValue(undefined);
  vi.mocked(createLessonPlayer).mockReturnValue({
    context:{resume:async()=>{}} as AudioContext, close:vi.fn(),stop:vi.fn(),play,
  });
  const { result, unmount } = renderHook(() => useLesson('ols',[]));
  await act(async () => { await result.current.begin('目标'); });
  await act(async () => { await result.current.toggleAudio(); });
  await act(async () => { await result.current.act({type:'played'}); });
  const [,start,end] = play.mock.calls[1];
  await act(async () => { void result.current.act({type:'interrupt'}); });
  act(() => { start(); end(); });
  expect(result.current.displayed).toEqual(first.cue);
  expect(result.current.playback).toBe('idle');
  expect(lessonAction).toHaveBeenCalledTimes(2);
  await act(async () => { resolve({...second,phase:'listening',revision:3,turn:2}); });
  act(() => { start(); end(); });
  expect(result.current.displayed).toEqual(first.cue);
  unmount();
});

it('连续开口取消前次转写，字幕不触发答疑，停课后忽略迟到的最终结果', async () => {
  const lesson: LessonSnapshot = {
    lessonId: crypto.randomUUID(), phase: 'presenting', title: '缓存', step: 1, total: 3, turn: 1, revision: 1,
    voice: 'demo', limitations: [], question: null, outcome: null, latestAnswer: null, lastPlayedId: 'main-1',
    cue: { id: 'main-2', title: '验证', narration: '第二段', kind: 'main', board: [], citations: [] },
  };
  vi.mocked(startLesson).mockResolvedValue(lesson);
  vi.mocked(lessonAction).mockImplementation(async (current, action) => ({
    ...current, turn: current.turn + 1, revision: current.revision + 1,
    phase: action.type === 'stop' ? 'stopped' : action.type === 'ask' ? 'explaining' : 'listening',
  }));
  vi.mocked(createLessonPlayer).mockReturnValue({
    context: { resume: async () => {} } as AudioContext, close: vi.fn(), stop: vi.fn(), play: vi.fn(),
  });
  const finals: Array<(text: string) => void> = [];
  const write = vi.fn();
  vi.mocked(streamTranscript).mockImplementation(() => ({
    result: new Promise<string>(resolve => finals.push(resolve)), finish: vi.fn(), write,
  }));
  const { result, unmount } = renderHook(() => useLesson('cache', []));
  await act(async () => { await result.current.begin('验证'); });
  await act(async () => { await result.current.toggleMic(); });
  const mic = vi.mocked(startLessonMic).mock.calls[0][2];
  const say = () => act(async () => {
    mic.start();
    mic.frame(new ArrayBuffer(6400));
    mic.end();
  });
  await say();
  await say();
  const calls = vi.mocked(streamTranscript).mock.calls;
  expect(calls[0][1].aborted).toBe(true);
  expect(write).toHaveBeenCalledTimes(2);
  await act(async () => {
    calls[1][2]('新问题');
    calls[0][2]('旧字幕');
    finals[0]('旧问题');
  });
  expect(result.current.partial).toBe('新问题');
  const asks = () => vi.mocked(lessonAction).mock.calls.map(args => args[1]).filter(action => action.type === 'ask');
  expect(asks()).toEqual([]);
  await act(async () => finals[1]('新问题是什么'));
  expect(asks()).toEqual([{ type: 'ask', text: '新问题是什么' }]);
  await say();
  await act(async () => { result.current.stop(); });
  await act(async () => finals[2]('迟到的问题'));
  expect(asks()).toHaveLength(1);
  expect(result.current.lesson?.phase).toBe('stopped');
  expect(result.current.partial).toBe('');
  unmount();
});

it.each([
  ['能换个例子说说现在这一步吗？', 'ask'],
  ['老师，我没听懂，能再讲一遍吗', 'ask'],
  ['请问，为什么这两列相同就不行？', 'ask'],
  ['提示一下', 'ask'],
  ['我想追问，这里的可逆是什么意思', 'ask'],
  ['因为列不满秩，所以不能求逆。', 'answer'],
  ['解释变量之间存在完全共线性。', 'answer'],
  ['我觉得是不能求逆吧？', 'answer'],
  ['答案是不能求逆，因为两列相同。', 'answer'],
] as const)('检查期间的语音“%s”走 %s，开口和中间字幕不提前判分', async (text, type) => {
  const { result, lesson, unmount } = teaching();
  const checking: LessonSnapshot = { ...lesson, phase: 'checking', cue: null, question: '为什么要列满秩？' };
  vi.mocked(startLesson).mockResolvedValueOnce(checking);
  vi.mocked(lessonAction).mockResolvedValueOnce({ ...checking, phase: 'listening', revision: 3, turn: 2 });
  let finish!: (value: string) => void;
  vi.mocked(streamTranscript).mockReturnValueOnce({
    result: new Promise(resolve => { finish = resolve; }), finish: vi.fn(), write: vi.fn(),
  });
  await act(async () => { await result.current.begin('公式'); await result.current.toggleMic(); });
  const mic = vi.mocked(startLessonMic).mock.calls[0][2];
  await act(async () => { mic.start(); mic.end(); });
  act(() => vi.mocked(streamTranscript).mock.calls[0][2]('为什么'));
  expect(lessonAction).toHaveBeenCalledTimes(1);
  await act(async () => finish(text));
  expect(vi.mocked(lessonAction).mock.calls.map(call => call[1])).toEqual([{ type: 'interrupt' }, { type, text }]);
  unmount();
});

it.each(['played', 'interrupt'] as const)('音频开启后 %s 请求失败仍能用文字继续当前讲解', async type => {
  const { result, lesson, player, unmount } = teaching();
  vi.mocked(lessonAction).mockRejectedValueOnce(new Error('连接断开'));
  await act(async () => { await result.current.begin('推导'); await result.current.toggleAudio(); });
  const [, start, end] = player.play.mock.calls[0];
  act(start);
  await act(async () => {
    if (type === 'played') end();
    else await result.current.act({ type });
  });
  expect(result.current.audioEnabled).toBe(false);
  expect(result.current.error).toContain('连接断开');
  expect(result.current.playback).toBe('idle');
  expect(result.current.displayed).toEqual(lesson.cue);
  expect(result.current.lesson?.step).toBe(1);
  vi.mocked(lessonAction).mockResolvedValueOnce({ ...lesson, step: 2, revision: 3 });
  await act(async () => { await result.current.act({ type: 'played' }); });
  expect(result.current.lesson?.step).toBe(2);
  unmount();
});
