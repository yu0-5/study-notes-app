import { afterEach, expect, it, vi } from 'vitest';
import type { LessonSnapshot } from '../../../shared/lesson';
import { liveClientSchema, packAudio, unpackAudio, type LiveServerMessage } from '../../../shared/lessonLive';
import { createLiveClass } from './liveClass';

const lesson: LessonSnapshot = {
  lessonId: '5a76cd56-4cf9-47af-ba11-549eb06f9160', title: '共享状态', realtime: true, voice: 'demo',
  phase: 'presenting', turn: 3, revision: 3, step: 1, total: 3, limitations: [],
  cue: { id: 'main-2', kind: 'main', title: '父组件', narration: '共享状态放在共同父组件中。', board: [], citations: [] },
  question: null, lastPlayedId: 'main-1', latestAnswer: null, outcome: null,
};
const pcm = new Uint8Array([0x34, 0x12, 0, 0]);

function setup() {
  vi.useFakeTimers();
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    bufferedAmount = 0;
    url: URL;
    binaryType = '';
    onmessage?: (event: { data: unknown }) => void;
    onclose?: () => void;
    send = vi.fn<(data: string | ArrayBuffer) => void>();
    close = vi.fn();
    constructor(url: URL) { this.url = url; sockets.push(this); }
    emit(frame: LiveServerMessage | ArrayBuffer) {
      this.onmessage?.({ data: frame instanceof ArrayBuffer ? frame : JSON.stringify(frame) });
    }
    controls() {
      return this.send.mock.calls.flatMap(([data]) =>
        typeof data === 'string' ? [liveClientSchema.parse(JSON.parse(data))] : []);
    }
  }
  vi.stubGlobal('WebSocket', Socket);
  const sync = vi.fn();
  const state = vi.fn();
  const live = createLiveClass(lesson.lessonId, sync, state);
  const socket = sockets[0];
  expect(live.ready()).toBe(false);
  expect(socket.url.pathname).toBe('/api/lessons/' + lesson.lessonId + '/live');
  expect(socket.binaryType).toBe('arraybuffer');
  socket.emit({ type: 'snapshot', lesson });
  expect(live.ready()).toBe(true);
  return { live, socket, sockets, sync, state };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('心跳超时后重连，先接收最新快照，不重发断线前的课堂动作和麦克风录音', async () => {
  const { live, socket, sockets, sync, state } = setup();
  vi.advanceTimersByTime(10000);
  expect(socket.controls()).toEqual([{ type: 'ping' }]);
  socket.emit({ type: 'pong' });
  vi.advanceTimersByTime(20000);
  expect(live.ready()).toBe(true);
  const signal = new AbortController().signal;
  const action = live.command(lesson, { type: 'interrupt' }, signal, vi.fn());
  const speech = live.transcript(lesson, signal, vi.fn());
  speech.write(pcm.buffer);
  vi.advanceTimersByTime(10000);
  expect(state).toHaveBeenLastCalledWith('reconnecting');
  await expect(action).rejects.toThrow('连接中断');
  await expect(speech.result).rejects.toThrow('连接中断');
  vi.advanceTimersByTime(500);
  expect(live.ready()).toBe(false);
  socket.emit({ type: 'snapshot', lesson });
  expect(sync).toHaveBeenCalledTimes(1);
  const latest = { ...lesson, turn: 4, revision: 4 };
  sockets[1].emit({ type: 'snapshot', lesson: latest });
  expect(sync).toHaveBeenLastCalledWith(latest);
  expect(state).toHaveBeenLastCalledWith('ready');
  expect(sockets[1].send).not.toHaveBeenCalled();
  live.close();
  vi.advanceTimersByTime(30000);
  expect(sockets).toHaveLength(2);
});

it('重连使用退避，连续四次失败后离线，主动关闭时取消待重连任务', () => {
  const { live, socket, sockets, state } = setup();
  socket.onclose!();
  for (const delay of [500, 1000, 2000, 4000]) {
    const before = sockets.length;
    vi.advanceTimersByTime(delay - 1);
    expect(sockets).toHaveLength(before);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(before + 1);
    sockets.at(-1)!.onclose!();
  }
  expect(state).toHaveBeenLastCalledWith('offline');
  expect(live.ready()).toBe(false);
  vi.advanceTimersByTime(60000);
  expect(sockets).toHaveLength(5);
  const next = setup();
  next.socket.onclose!();
  next.live.close();
  vi.advanceTimersByTime(10000);
  expect(next.sockets).toHaveLength(1);
});

it('取消合成后丢弃迟到的音频和结束帧，同一连接上的识别仍能按顺序完成', async () => {
  const { live, socket } = setup();
  const cancel = new AbortController();
  const receive = vi.fn();
  const partial = vi.fn();
  const output = live.audio(3, 'main-2', 0, cancel.signal, receive);
  const input = live.transcript(lesson, new AbortController().signal, partial);
  socket.emit(packAudio(1, 0, 24000, pcm));
  expect(receive).toHaveBeenCalledWith(pcm.buffer, 24000);
  cancel.abort();
  await expect(output).rejects.toThrow('取消');
  socket.emit(packAudio(1, 1, 24000, pcm));
  socket.emit({ type: 'tts.end', streamId: 1 });
  expect(receive).toHaveBeenCalledTimes(1);
  input.write(pcm.buffer);
  const frame = socket.send.mock.lastCall![0] as ArrayBuffer;
  expect(unpackAudio(new Uint8Array(frame))).toEqual({ streamId: 2, seq: 0, rate: 16000, pcm });
  socket.emit({ type: 'asr.partial', streamId: 2, text: '举' });
  input.finish();
  input.finish();
  socket.emit({ type: 'asr.final', streamId: 2, text: '举例' });
  socket.emit({ type: 'asr.partial', streamId: 2, text: '迟到' });
  await expect(input.result).resolves.toBe('举例');
  expect(partial.mock.calls).toEqual([['举']]);
  expect(socket.controls()).toEqual([
    { type: 'tts.start', streamId: 1, turn: 3, cueId: 'main-2', index: 0 },
    { type: 'asr.start', streamId: 2, turn: 3, cueId: 'main-2' },
    { type: 'cancel', streamId: 1 }, { type: 'asr.finish', streamId: 2 },
  ]);
  live.close();
});

it('按动作编号分发答疑，取消后迟到的句子与快照不能污染下一回合', async () => {
  const { live, socket, sync } = setup();
  const cancel = new AbortController();
  const sentence = vi.fn();
  const ask = (signal: AbortSignal) => live.command(lesson, { type: 'ask', text: '为什么？' }, signal, sentence);
  const first = ask(cancel.signal);
  cancel.abort();
  await expect(first).rejects.toHaveProperty('name', 'AbortError');
  const current = ask(new AbortController().signal);
  const [old, fresh] = socket.controls().flatMap(m => m.type === 'action' ? [m.envelope.actionId] : []);
  const cue = { ...lesson.cue!, id: 'reply', kind: 'reply' as const };
  const next = { ...lesson, cue, turn: 4, revision: 4 };
  for (const actionId of [old, fresh]) {
    socket.emit({ type: 'sentence', actionId, turn: 4, index: 0, cue });
    socket.emit({ type: 'snapshot', actionId, lesson: next });
  }
  await expect(current).resolves.toEqual(next);
  expect(sentence.mock.calls).toEqual([[cue, 4, 0, fresh]]);
  expect(sync).toHaveBeenCalledTimes(1);
  live.close();
});

it.each([[2, 24000], [0, 24000], [1, 16000]])('拒绝缺帧、重复帧和采样率突变，seq=%i rate=%i', async (seq, rate) => {
  const { live, socket } = setup();
  const receive = vi.fn();
  const result = live.audio(3, 'main-2', 1, new AbortController().signal, receive);
  socket.emit(packAudio(1, 0, 24000, pcm));
  socket.emit(packAudio(1, seq, rate, pcm));
  socket.emit({ type: 'tts.end', streamId: 1 });
  await expect(result).rejects.toThrow();
  expect(receive).toHaveBeenCalledTimes(1);
  live.close();
});
