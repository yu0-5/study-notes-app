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
