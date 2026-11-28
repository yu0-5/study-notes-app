import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createStreamTextBuffer } from './streamTextBuffer';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('连续片段只调度一个刷新，保留顺序和跨片段 Unicode', () => {
  const flush = vi.fn();
  const buffer = createStreamTextBuffer(flush);
  for (const text of ['前', '\ud83d', '\ude00', '后']) buffer.push(text);
  expect(flush).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(32);
  expect(flush.mock.calls).toEqual([['前😀后']]);
  buffer.push('尾部');
  buffer.finish();
  buffer.finish();
  buffer.push('迟到');
  vi.runAllTimers();
  expect(flush.mock.calls).toEqual([['前😀后'], ['尾部']]);
  expect(vi.getTimerCount()).toBe(0);
});

it('删除或卸载时丢弃待刷新文本，取消定时器和页面监听', () => {
  const flush = vi.fn();
  const remove = vi.spyOn(document, 'removeEventListener');
  const buffer = createStreamTextBuffer(flush);
  buffer.push('不应复活');
  buffer.cancel();
  buffer.push('迟到片段');
  buffer.finish();
  document.dispatchEvent(new Event('visibilitychange'));
  vi.runAllTimers();
  expect(flush).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  expect(remove).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
});

it('切到后台及时刷新，后续片段仍可继续接收', () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const flush = vi.fn();
  const buffer = createStreamTextBuffer(flush);
  buffer.push('后台前');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(flush.mock.calls).toEqual([['后台前']]);
  expect(vi.getTimerCount()).toBe(0);
  buffer.push('');
  expect(vi.getTimerCount()).toBe(0);
  buffer.push('最后一段');
  buffer.finish();
  expect(flush.mock.calls).toEqual([['后台前'], ['最后一段']]);
});
