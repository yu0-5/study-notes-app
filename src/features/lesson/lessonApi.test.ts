import { afterEach, expect, it, vi } from 'vitest';
import type { LessonSnapshot } from '../../../shared/lesson';
import { streamTranscript } from './lessonApi';

class TestSocket {
  static current: TestSocket;
  static OPEN = 1;
  readyState = 0;
  url: URL;
  onopen = () => {};
  onmessage = (_event: { data: string }) => { void _event; };
  send = vi.fn();
  close = vi.fn();
  constructor(url: URL) { this.url = url; TestSocket.current = this; }
  emit(type: string, text: string) { this.onmessage({ data: JSON.stringify({ type, text }) }); }
}

const lesson = { lessonId: 'test', turn: 7, cue: { id: 'main-2' } } as LessonSnapshot;
afterEach(() => vi.unstubAllGlobals());

it('课堂语音地址包含 API 前缀和回合，建连前缓存的首帧、结束信号依序发送', async () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const update = vi.fn();
  const stream = streamTranscript(lesson, new AbortController().signal, update);
  const socket = TestSocket.current;
  expect(socket.url.pathname + socket.url.search).toBe('/api/lessons/test/speech?turn=7&cue=main-2');
  const pcm = new ArrayBuffer(512);
  stream.write(pcm);
  stream.finish();
  expect(socket.send).not.toHaveBeenCalled();
  socket.readyState = 1;
  socket.onopen();
  expect(socket.send.mock.calls).toEqual([[pcm], ['finish']]);
  socket.emit('partial', '举');
  socket.emit('final', '举例');
  socket.emit('partial', '过期');
  expect(update.mock.calls).toEqual([['举']]);
  await expect(stream.result).resolves.toBe('举例');
  expect(socket.close).toHaveBeenCalledTimes(1);
});

it('取消后不再展示中间结果或提交迟到的最终转写', async () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const update = vi.fn();
  const controller = new AbortController();
  const stream = streamTranscript(lesson, controller.signal, update);
  const socket = TestSocket.current;
  controller.abort();
  socket.emit('partial', '迟到');
  socket.emit('final', '迟到');
  expect(update).not.toHaveBeenCalled();
  await expect(stream.result).rejects.toThrow('取消');
});
