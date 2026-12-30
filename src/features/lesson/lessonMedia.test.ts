import { afterEach, expect, it, vi } from 'vitest';
import { createLessonPlayer, isPlaybackEcho, startLessonMic } from './lessonMedia';
import { frameBytes, maxPcmBytes } from '../../../shared/lessonAudio';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('识别播放原句，保留学生的短回答和相似追问', () => {
  const text = '先计算斜率的标准误，再看 t 值。';
  expect(isPlaybackEcho('计算斜率的标准误。', text)).toBe(true);
  expect(isPlaybackEcho('标准误', text)).toBe(false);
  expect(isPlaybackEcho('为什么先计算斜率的标准误？', text)).toBe(false);
  expect(isPlaybackEcho('贝塔估计值需要判断秩。', 'β̂ 需要判断秩。')).toBe(true);
});

it('同堂课答疑后复播可复用已解码音频，只保留最近两段，超大音频不缓存', async () => {
  const decode = vi.fn(async (bytes: ArrayBuffer) => ({ length: bytes.byteLength === 1 ? 48000 : 3_000_000, numberOfChannels: 1 }));
  vi.stubGlobal('AudioContext', class {
    state = 'running';
    createBufferSource() { return { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }; }
    decodeAudioData = decode;
    async close() {}
  });
  const player = createLessonPlayer();
  const load = vi.fn(async (key: string) => new ArrayBuffer(key === 'big' ? 2 : 1));
  const play = (key: string) => player.play(() => load(key), vi.fn(), vi.fn(), key);
  for (const key of ['main', 'reply', 'main', 'next', 'reply', 'big', 'big']) await play(key);
  expect(load.mock.calls.flat()).toEqual(['main', 'reply', 'next', 'reply', 'big', 'big']);
  expect(decode).toHaveBeenCalledTimes(6);
  player.close();
  await createLessonPlayer().play(() => load('main'), vi.fn(), vi.fn(), 'main');
  expect(load).toHaveBeenCalledTimes(7);
});

it('末帧附近的打断取消待发送确认，续讲实际播完再确认一次', async () => {
  vi.useFakeTimers();
  const source = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), onended: () => {} };
  vi.stubGlobal('AudioContext', class {
    state = 'running';
    createBufferSource() { return source; }
    async decodeAudioData() { return {}; }
  });
  const ended = vi.fn();
  const player = createLessonPlayer();
  const play = () => player.play(async () => new ArrayBuffer(1), vi.fn(), ended);
  await play();
  source.onended();
  vi.advanceTimersByTime(80);
  player.stop();
  vi.runAllTimers();
  expect(ended).not.toHaveBeenCalled();
  await play();
  expect(ended).not.toHaveBeenCalled();
  source.onended();
  vi.runAllTimers();
  expect(ended).toHaveBeenCalledTimes(1);
});

function playback() {
  vi.useFakeTimers();
  const sources: { start: ReturnType<typeof vi.fn>; onended: () => void }[] = [];
  let clock = 10;
  vi.stubGlobal('AudioContext', class {
    state = 'running';
    get currentTime() { return clock; }
    createBufferSource() {
      const source = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), onended: () => {} };
      sources.push(source);
      return source;
    }
    async decodeAudioData() { return { length: 480000, numberOfChannels: 1, duration: 10 }; }
  });
  const player = createLessonPlayer();
  const load = vi.fn(async (key: string) => new ArrayBuffer(key.length));
  const ended = vi.fn();
  const started = vi.fn();
  const play = async (key: string) => {
    await player.play(() => load(key), started, ended, key);
    return sources.at(-1)!;
  };
  return { play, player, load, started, ended, advance(seconds: number) { clock += seconds; } };
}

it('插入多次答疑仍从主讲中断前约六百毫秒续播，不计入答疑时间，也不因连续打断反复后退', async () => {
  const { play, player, load, started, ended, advance } = playback();
  const stale = (await play('讲解')).onended;
  advance(4);
  player.stop();
  for (const key of ['第一次追问', '第二次追问', '第三次追问']) {
    await play(key);
    advance(2);
  }
  const resumed = await play('讲解');
  expect(resumed.start).toHaveBeenCalledWith(0, expect.closeTo(3.4));
  expect(started).toHaveBeenLastCalledWith(expect.closeTo(3.4));
  expect(load.mock.calls.flat()).toEqual(['讲解', '第一次追问', '第二次追问', '第三次追问']);
  stale();
  vi.runAllTimers();
  expect(ended).not.toHaveBeenCalled();
  advance(0.1);
  player.stop();
  expect((await play('讲解')).start).toHaveBeenCalledWith(0, expect.closeTo(3.4));
  advance(2);
  player.stop();
  expect((await play('讲解')).start).toHaveBeenCalledWith(0, expect.closeTo(4.8));
});

it('文字确认只清对应段落的进度，仍能使用解码缓存', async () => {
  const { play, player, advance, load } = playback();
  await play('讲解');
  advance(3);
  player.stop();
  await play('追问');
  advance(1);
  player.stop();
  player.clearProgress?.('追问');
  expect((await play('追问')).start).toHaveBeenCalledWith(0, 0);
  expect((await play('讲解')).start).toHaveBeenCalledWith(0, expect.closeTo(2.4));
  expect(load).toHaveBeenCalledTimes(2);
});

it('末帧打断只重放尾声，确认结束后同一段再听从零开始', async () => {
  const { play, player, ended, advance } = playback();
  const first = await play('末段');
  advance(10);
  first.onended();
  advance(0.08);
  vi.advanceTimersByTime(80);
  player.stop();
  vi.runAllTimers();
  expect(ended).not.toHaveBeenCalled();
  const tail = await play('末段');
  expect(tail.start).toHaveBeenCalledWith(0, expect.closeTo(9.4));
  advance(0.6);
  tail.onended();
  vi.runAllTimers();
  expect(ended).toHaveBeenCalledTimes(1);
  expect((await play('末段')).start).toHaveBeenCalledWith(0, 0);
});

it('句中停顿六百毫秒仍属同一发言，七百毫秒结束，分帧和总时长不越界', async () => {
  const port = { onmessage: vi.fn<(event: { data: Float32Array }) => void>(), close: vi.fn() };
  const node = { connect: vi.fn().mockReturnThis(), disconnect: vi.fn() };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
  vi.stubGlobal('AudioWorkletNode', class { port = port; disconnect = vi.fn(); });
  const context = {
    sampleRate: 48000, audioWorklet: { addModule: vi.fn() }, createMediaStreamSource: () => node,
    createGain: () => ({ gain: { value: 1 }, disconnect: vi.fn() }),
  } as unknown as AudioContext;
  const events = { start: vi.fn(() => true), frame: vi.fn<(pcm: ArrayBuffer) => void>(), end: vi.fn(), lost: vi.fn() };
  const controller = new AbortController();
  await startLessonMic(context, controller.signal, events);
  const feed = (count: number, amplitude: number) => {
    const data = new Float32Array(960).fill(amplitude);
    for (let i = 0; i < count; i++) port.onmessage({ data });
  };
  feed(4, 0.1);
  expect(events.start).toHaveBeenCalledTimes(1);
  feed(30, 0);
  expect(events.end).not.toHaveBeenCalled();
  feed(6, 0.1);
  feed(35, 0);
  expect(events.start).toHaveBeenCalledTimes(1);
  expect(events.end).toHaveBeenCalledTimes(1);
  events.frame.mockClear();
  feed(600, 0.1);
  expect(events.end).toHaveBeenCalledTimes(2);
  const sizes = events.frame.mock.calls.map(([pcm]) => pcm.byteLength);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(frameBytes);
  expect(sizes.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(maxPcmBytes);
  controller.abort();
});
