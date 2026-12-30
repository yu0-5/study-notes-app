import { afterEach, expect, it, vi } from 'vitest';
import { createLessonPlayer } from './lessonMedia';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function setup() {
  vi.useFakeTimers();
  const origin = Date.now();
  const sources: { buffer: AudioBuffer; stop: ReturnType<typeof vi.fn> }[] = [];
  class AudioContextMock {
    state = 'running';
    get currentTime() { return (Date.now() - origin) / 1000; }
    createBuffer(_channels: number, length: number, rate: number) {
      const samples = new Float32Array(length);
      return { length, duration: length / rate, getChannelData: () => samples };
    }
    createBufferSource() {
      const source = {
        buffer: undefined as unknown as AudioBuffer,
        connect: vi.fn(), disconnect: vi.fn(), stop: vi.fn(),
        onended: null as (() => void) | null,
        start: vi.fn((when: number, offset: number) => {
          const playTime = when - this.currentTime + source.buffer.duration - offset;
          // Deliver even a cancelled callback, as if it was already on the event queue.
          setTimeout(source.onended!, Math.round(playTime * 1000));
        }),
      };
      sources.push(source);
      return source;
    }
    async close() {}
  }
  vi.stubGlobal('AudioContext', AudioContextMock);
  const player = createLessonPlayer();
  const started = vi.fn();
  const ended = vi.fn();
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return { player, play: player.playStream!, started, ended, sources, advance };
}

type Load = Parameters<NonNullable<ReturnType<typeof createLessonPlayer>['playStream']>>[0];
const pcm = (ms: number) => new Int16Array(ms * 24).fill(-16384).buffer;

it('首块 PCM 在合成完毕前播放，音频断流时不推进，下一句实际开始才换板书', async () => {
  const { play, started, ended, advance, sources } = setup();
  let push!: Parameters<Load>[2];
  let finish!: () => void;
  const pending = play(async (i, _, receive) => {
    if (i === 0) {
      push = receive;
      await new Promise<void>(resolve => { finish = resolve; });
    } else receive(pcm(200), 24000);
  }, 2, started, ended, 'main');
  push(pcm(120), 24000);
  expect(started).toHaveBeenCalledWith(0, 0);
  expect(sources[0].buffer.getChannelData(0)[0]).toBe(-0.5);
  await advance(1000);
  expect(ended).not.toHaveBeenCalled();
  push(pcm(240), 24000);
  finish();
  await pending;
  expect(started).toHaveBeenCalledTimes(1);
  await advance(235);
  expect(started).toHaveBeenCalledTimes(1);
  await advance(20);
  expect(started).toHaveBeenLastCalledWith(1, expect.closeTo(0.36));
  expect(ended).not.toHaveBeenCalled();
  await advance(200);
  expect(ended).not.toHaveBeenCalled();
  await advance(150);
  expect(ended).toHaveBeenCalledTimes(1);
});

it('中断即取消合成、停止已排队的所有音源，迟到的回复和板书不生效', async () => {
  const { play, player, started, ended, advance, sources } = setup();
  let signal!: AbortSignal;
  let finish!: () => void;
  const pending = play(async (i, current, receive) => {
    signal = current;
    receive(pcm(120), 24000);
    if (i === 1) {
      await new Promise<void>(resolve => { finish = resolve; });
      receive(pcm(200), 24000);
    }
  }, 2, started, ended, 'main');
  await advance(50);
  const count = sources.length;
  player.stop();
  expect(signal.aborted).toBe(true);
  expect(sources.every(s => s.stop.mock.calls.length === 1)).toBe(true);
  finish();
  await pending;
  await advance(800);
  expect(sources).toHaveLength(count);
  expect(started).toHaveBeenCalledTimes(1);
  expect(ended).not.toHaveBeenCalled();
});

it('同段续讲跳过已播句，复用已完成的音频，末帧打断仍不能误报完成', async () => {
  const { play, player, started, ended, advance, sources } = setup();
  const load = vi.fn<Load>(async (_, __, receive) => receive(pcm(1000), 24000));
  await play(load, 2, started, ended, 'main');
  expect(sources.length).toBeLessThan(10);
  await advance(1800);
  player.stop();
  await play(load, 2, started, ended, 'main');
  expect(started).toHaveBeenLastCalledWith(1, expect.closeTo(1.2));
  await advance(875);
  player.stop();
  await advance(200);
  expect(ended).not.toHaveBeenCalled();
  await play(load, 2, started, ended, 'main');
  expect(started).toHaveBeenLastCalledWith(1, expect.closeTo(1.4));
  await advance(800);
  expect(ended).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(2);
});

it('遭打断的半句重新合成，断流时间不计入进度，文字确认后清除进度', async () => {
  const { play, player, started, ended, advance } = setup();
  let finish!: () => void;
  const partial = play(async (_, __, receive) => {
    receive(pcm(1000), 24000);
    await new Promise<void>(resolve => { finish = resolve; });
  }, 1, started, ended, 'main');
  await advance(3000);
  player.stop();
  finish();
  await partial;
  const load = vi.fn<Load>(async (_, __, receive) => receive(pcm(1500), 24000));
  await play(load, 1, started, ended, 'main');
  expect(load).toHaveBeenCalledTimes(1);
  expect(started).toHaveBeenLastCalledWith(0, expect.closeTo(0.4));
  player.stop();
  player.clearProgress?.('main');
  await play(load, 1, started, ended, 'main');
  expect(load).toHaveBeenCalledTimes(1);
  expect(started).toHaveBeenLastCalledWith(0, 0);
  expect(ended).not.toHaveBeenCalled();
});

it('播放中的一句和下一句之外不提前合成，切到下一句才请求第三句', async () => {
  const { play, started, ended, advance } = setup();
  const load = vi.fn<Load>(async (_, __, receive) => receive(pcm(500), 24000));
  const pending = play(load, 3, started, ended, 'main');
  await advance(480);
  expect(load).toHaveBeenCalledTimes(2);
  await advance(40);
  await pending;
  expect(load).toHaveBeenCalledTimes(3);
  await advance(1200);
  expect(started.mock.calls.map(([index]) => index)).toEqual([0, 1, 2]);
  expect(ended).toHaveBeenCalledTimes(1);
});

it('未来讲稿尚未生成时保留进度，收到整条结束信号后才能确认', async () => {
  const { play, started, ended, advance } = setup();
  let done!: (more: boolean) => void;
  const pending = play(async (_, __, receive) => receive(pcm(160), 24000),
    async i => i === 0 || new Promise(resolve => { done = resolve; }), started, ended, 'reply');
  await advance(600);
  expect(started).toHaveBeenCalledTimes(1);
  expect(ended).not.toHaveBeenCalled();
  done(false);
  await pending;
  await advance(150);
  expect(ended).toHaveBeenCalledTimes(1);
});

it('只预取下一句，关闭后迟到的讲稿不能重新排入播放', async () => {
  const { play, player, started, ended, advance } = setup();
  let more!: (available: boolean) => void;
  const load = vi.fn<Load>(async (_, __, receive) => receive(pcm(500), 24000));
  const pending = play(load, async i => i < 2 || new Promise(resolve => { more = resolve; }), started, ended, 'reply');
  await advance(50);
  expect(load).toHaveBeenCalledTimes(2);
  player.close();
  more(true);
  await pending;
  await advance(1200);
  expect(load).toHaveBeenCalledTimes(2);
  expect(started).toHaveBeenCalledTimes(1);
  expect(ended).not.toHaveBeenCalled();
});

it('小包合并播放，不为每个采样点创建音源，末尾不足一帧也保留', async () => {
  const { play, started, ended, sources, advance } = setup();
  await play(async (_, __, receive) => {
    for (let i = 0; i < 200; i++) receive(pcm(1), 24000);
  }, 1, started, ended, 'main');
  await advance(400);
  expect(sources.length).toBeLessThan(10);
  expect(sources.reduce((sum, s) => sum + s.buffer.length, 0)).toBe(24 * 200);
  expect(ended).toHaveBeenCalledTimes(1);
});

it('空音频、无效采样和播放中途失败都会释放队列，拒绝继续推进', async () => {
  const { play, started, ended, sources, advance } = setup();
  await expect(play(async () => {}, 1, started, ended, 'empty')).rejects.toThrow();
  await expect(play(async (_, __, receive) => receive(new ArrayBuffer(3), 24000), 1, started, ended, 'bad')).rejects.toThrow();
  await expect(play(async (_, __, receive) => {
    receive(pcm(400), 24000);
    throw new Error('合成超时');
  }, 1, started, ended, 'failed')).rejects.toThrow('合成超时');
  expect(sources.every(s => s.stop.mock.calls.length === 1)).toBe(true);
  await advance(800);
  expect(ended).not.toHaveBeenCalled();
});
