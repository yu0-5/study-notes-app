import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App';

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  localStorage.setItem('study-workspace-v1', JSON.stringify({ documents: [], notes: {} }));
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('禁止模型请求'); }));
});
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); });

it('正常模式首次打开是真实空态，演示讲义不会自动注入', () => {
  localStorage.clear();
  render(<App />);
  expect(screen.getByText('还没有资料，点击 ＋ 上传第一份学习材料。')).toBeDefined();
  expect(screen.queryByText('演示讲义：会计如何提供决策信息')).toBeNull();
  expect(screen.queryByRole('button', { name: /载入会计原理讲义/ })).toBeNull();
  expect(vi.mocked(fetch)).not.toHaveBeenCalled();
});

it('只有服务端启用演示模式才可载入内置讲义', () => {
  render(<App demo />);
  fireEvent.click(screen.getByRole('button', { name: /载入会计原理讲义/ }));
  expect(screen.getByRole('tab', { name: '快速解答' })).toBeDefined();
  expect(vi.mocked(fetch)).not.toHaveBeenCalled();
});

it('首页通过加号导入后进入三栏，保留诉求；收起和重新展开不丢资料或输入', async () => {
  const view = render(<App />);
  const home = screen.getByRole('main');
  fireEvent.change(within(home).getByRole('textbox', { name: '学习诉求' }), { target: { value: '请用生活中的例子解释，并给出练习答案' } });
  const file = new File(['# 我的资料\n\n学习内容'], '自由学习.md', { type: 'text/markdown' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode('# 我的资料\n\n学习内容').buffer });
  fireEvent.change(home.querySelector('input[type="file"]')!, { target: { files: [file] } });
  expect(await screen.findByRole('heading', { name: '自由学习' })).toBeDefined();
  expect(view.container.querySelector('.workspace--library-open')).not.toBeNull();
  expect((screen.getByRole('textbox', { name: '学习诉求' }) as HTMLTextAreaElement).value).toBe('请用生活中的例子解释，并给出练习答案');
  expect(screen.queryByRole('combobox', { name: '学习目标' })).toBeNull();
  expect(screen.queryByText('原文范围')).toBeNull();
  expect(screen.queryByRole('button', { name: '确认本次生成输入' })).toBeNull();
  expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '收起' }));
  expect(view.container.querySelector('.workspace--library-open')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '资料' }));
  expect(screen.getByRole('button', { name: '自由学习' })).toBeDefined();
});

it('资料栏收起后导入失败仍在对话输入旁显示原因，保留当前文件和诉求', async () => {
  localStorage.setItem('study-workspace-v1', JSON.stringify({ documents: [
    { id: 'a', projectId: 'project-default', title: '已有资料', content: '正文', format: 'text' },
    { id: 'b', projectId: 'project-default', title: '其他资料', content: '其他正文', format: 'text' },
  ], notes: {} }));
  const view = render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '已有资料' }));
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: '保留我的问题' } });
  fireEvent.change(view.container.querySelector('.right-workspace input[type=file]')!, {
    target: { files: [new File(['不支持'], '资料.exe')] },
  });
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', '请选择 TXT、Markdown 或 PDF 文件');
  expect((screen.getByRole('textbox', { name: '学习诉求' }) as HTMLTextAreaElement).value).toBe('保留我的问题');
  expect(screen.getByRole('heading', { name: '已有资料' })).toBeDefined();
  expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '资料' }));
  fireEvent.click(screen.getByRole('button', { name: '其他资料' }));
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '已有资料' }));
  expect((screen.getByRole('textbox', { name: '学习诉求' }) as HTMLTextAreaElement).value).toBe('保留我的问题');
});
