import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import App from '../App';
const oldRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');
beforeEach(() => {
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true,
    value: () => ({ left: 100, bottom: 130, width: 100, height: 20 }) });
  localStorage.setItem('study-workspace-v1', JSON.stringify({ documents: [
    { id: 'a', projectId: 'project-default', title: '资料 A', content: '共享状态放到公共父组件。', format: 'text' },
  ], notes: { a: '原有笔记' } }));
});
afterEach(() => {
  cleanup(); window.getSelection()?.removeAllRanges(); localStorage.clear(); sessionStorage.clear();
  if (oldRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', oldRect);
  else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
});
function select(element: Element) {
  const range = document.createRange(); range.selectNodeContents(element);
  window.getSelection()?.removeAllRanges(); window.getSelection()?.addRange(range);
  fireEvent.pointerUp(element);
}
it('选中原文后追加笔记并保留原内容，不强制切换；用户可继续去编辑', () => {
  const view = render(<App />); fireEvent.click(screen.getByRole('button', { name: '资料 A' }));
  select(view.container.querySelector('.reader-content')!);
  expect(screen.queryByRole('button', { name: '制成闪卡' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '＋ 加入笔记' }));
  expect(screen.getByRole('tab', { name: '快速解答' }).getAttribute('aria-selected')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '查看笔记' }));
  expect((screen.getByRole('textbox', { name: '我的笔记' }) as HTMLTextAreaElement).value).toBe('原有笔记\n\n共享状态放到公共父组件。');
  expect(JSON.parse(localStorage.getItem('study-workspace-v1')!).notes.a).toBe('原有笔记');
});
it('工具栏或编辑区的文字选区不会出现加入笔记入口', () => {
  render(<App />); fireEvent.click(screen.getByRole('button', { name: '资料 A' }));
  select(screen.getByRole('tab', { name: '快速解答' }));
  expect(screen.queryByRole('button', { name: '＋ 加入笔记' })).toBeNull();
});
