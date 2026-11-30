import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useChatScroll } from './useChatScroll';
import type { ChatMessage } from '../types/chat';

let resizeCallbacks: Set<() => void>;
beforeEach(() => {
  resizeCallbacks = new Set();
  vi.stubGlobal('ResizeObserver', class {
    callback: () => void;
    constructor(callback: () => void) { this.callback = callback; resizeCallbacks.add(callback); }
    observe() {}
    disconnect() { resizeCallbacks.delete(this.callback); }
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const answer = (id = 'answer-a', content = '正文'): ChatMessage[] => [
  { id, role: 'assistant', content, status: 'streaming', mode: 'ai' },
];
function Harness({ documentId = 'a', messages = answer(), active = true, revealCompleted = false }) {
  const { viewportRef, contentRef, onScroll, showLatest, scrollToLatest, preserveReadingPosition } = useChatScroll(documentId, messages, active, 0, revealCompleted);
  return <>
    <div ref={viewportRef} onScroll={onScroll} aria-label="对话记录">
      <div ref={contentRef}>{messages.map((message) => <div data-message-id={message.id} key={message.id}><p data-answer-start>{message.content}</p></div>)}</div>
    </div>
    {showLatest && <button onClick={scrollToLatest}>回到最新</button>}
    <button onClick={preserveReadingPosition}>保持位置</button>
  </>;
}
function geometry() {
  const viewport = screen.getByLabelText('对话记录');
  const layout = { height: 1200, viewportHeight: 200, top: 0 };
  Object.defineProperties(viewport, {
    scrollHeight: { configurable: true, get: () => layout.height },
    clientHeight: { configurable: true, get: () => layout.viewportHeight },
    scrollTop: { configurable: true, get: () => layout.top,
      set: (value) => { layout.top = Math.max(0, Math.min(value, layout.height - layout.viewportHeight)); } },
  });
  const resize = () => act(() => { resizeCallbacks.forEach((callback) => callback()); });
  resize();
  return { viewport, layout, resize };
}

it('底部跟随增量和窗口变化，向上阅读后暂停，点击回到最新恢复跟随', () => {
  const view = render(<Harness />);
  const { viewport, layout, resize } = geometry();
  expect(layout.top).toBe(1000);
  layout.height = 1500; resize(); expect(layout.top).toBe(1300);
  viewport.scrollTop = 100; fireEvent.scroll(viewport);
  layout.height = 1900;
  view.rerender(<Harness messages={answer('answer-a', '新生成的更多正文')} />);
  resize(); expect(layout.top).toBe(100);
  expect(screen.getByRole('button', { name: '回到最新' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '回到最新' }));
  expect(layout.top).toBe(1700);
  expect(screen.queryByRole('button', { name: '回到最新' })).toBeNull();
  layout.viewportHeight = 300; resize(); expect(layout.top).toBe(1600);
  layout.height = 2100; resize(); expect(layout.top).toBe(1800);
});

it('手动回到底部附近也会恢复跟随，新一问主动带到最新', () => {
  const view = render(<Harness />);
  const { viewport, layout, resize } = geometry();
  viewport.scrollTop = 100; fireEvent.scroll(viewport);
  viewport.scrollTop = 970; fireEvent.scroll(viewport);
  layout.height = 1600; resize(); expect(layout.top).toBe(1400);
  viewport.scrollTop = 80; fireEvent.scroll(viewport);
  view.rerender(<Harness messages={answer('answer-new')} />);
  expect(layout.top).toBe(1400);
});

it('切换个人笔记期间不改阅读位置，切换资料后各自保留阅读位置', () => {
  const view = render(<Harness />);
  const { viewport, layout, resize } = geometry();
  viewport.scrollTop = 120; fireEvent.scroll(viewport);
  view.rerender(<Harness active={false} messages={answer('answer-a', '后台继续生成')} />);
  layout.height = 1700; resize();
  expect(layout.top).toBe(120);
  view.rerender(<Harness messages={answer('answer-a', '后台继续生成')} />);
  expect(layout.top).toBe(120);
  view.rerender(<Harness documentId="b" messages={answer('answer-b')} />);
  expect(layout.top).toBe(1500);
  viewport.scrollTop = 240; fireEvent.scroll(viewport);
  view.rerender(<Harness messages={answer('answer-a', '后台继续生成')} />);
  expect(layout.top).toBe(120);
  view.rerender(<Harness documentId="b" messages={answer('answer-b')} />);
  expect(layout.top).toBe(240);
  view.unmount();
  expect(resizeCallbacks.size).toBe(0);
});

it('报告整体完成时展示正文开头，展开原文增加高度后仍保持阅读位置', () => {
  const waiting: ChatMessage[] = [{ ...answer()[0], status: 'waiting' }];
  const view = render(<Harness messages={waiting} revealCompleted />);
  const { layout, resize } = geometry();
  const start = document.querySelector('[data-answer-start]')!;
  vi.spyOn(start, 'getBoundingClientRect').mockImplementation(() => ({ top: 320 - layout.top }) as DOMRect);
  view.rerender(<Harness messages={[{ ...waiting[0], status: 'completed' }]} revealCompleted />);
  expect(layout.top).toBe(320);
  fireEvent.click(screen.getByRole('button', { name: '回到最新' }));
  expect(layout.top).toBe(1000);
  fireEvent.click(screen.getByRole('button', { name: '保持位置' }));
  layout.height = 2000; resize();
  expect(layout.top).toBe(1000);
});

it('报告完成不打断用户正在向上阅读的旧内容', () => {
  const waiting: ChatMessage[] = [{ ...answer()[0], status: 'waiting' }];
  const view = render(<Harness messages={waiting} revealCompleted />);
  const { layout, viewport } = geometry();
  viewport.scrollTop = 100; fireEvent.scroll(viewport);
  view.rerender(<Harness messages={[{ ...waiting[0], status: 'completed' }]} revealCompleted />);
  expect(layout.top).toBe(100);
});
