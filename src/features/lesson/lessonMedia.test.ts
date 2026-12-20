import { afterEach, expect, it, vi } from 'vitest';
import { createLessonPlayer, isPlaybackEcho } from './lessonMedia';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('识别播放原句，保留学生的短回答和相似追问', () => {
  const text = '先计算斜率的标准误，再看 t 值。';
  expect(isPlaybackEcho('计算斜率的标准误。', text)).toBe(true);
  expect(isPlaybackEcho('标准误', text)).toBe(false);
  expect(isPlaybackEcho('为什么先计算斜率的标准误？', text)).toBe(false);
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
