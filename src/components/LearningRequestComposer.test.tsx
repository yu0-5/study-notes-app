import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LearningRequestComposer } from './LearningRequestComposer';
import type { DocumentImportResult } from '../types/document';

afterEach(cleanup);
const imported: DocumentImportResult = { ok: true, document: { id: 'a', title: '资料', content: '内容', projectId: 'p', format: 'text' } };
const props = () => ({ value: '请讲解', onChange: vi.fn(), disabled: false,
  onImport: vi.fn<(file: File) => Promise<DocumentImportResult>>().mockResolvedValue(imported),
  onSubmit: vi.fn(), actionLabel: '开始研读' });

it('自由输入与示例报告修改，示例保留原有诉求', () => {
  const input = props();
  const view = render(<LearningRequestComposer {...input} />);
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: '给我代码例子' } });
  expect(input.onChange).toHaveBeenCalledWith('给我代码例子');
  view.rerender(<LearningRequestComposer {...input} value="给我代码例子" />);
  fireEvent.click(screen.getByRole('button', { name: '面试准备' }));
  expect(input.onChange.mock.calls.at(-1)?.[0]).toContain('给我代码例子\n');
  expect(input.onChange.mock.calls.at(-1)?.[0]).toContain('参考回答');
});

it('快捷问题重复点击不重复追加，并保留手写内容', () => {
  const input = props();
  const view = render(<LearningRequestComposer {...input} value="我的草稿" />);
  fireEvent.click(screen.getByRole('button', { name: '梳理重点' }));
  const once = input.onChange.mock.calls.at(-1)?.[0] as string;
  expect(once).toContain('我的草稿\n');
  view.rerender(<LearningRequestComposer {...input} value={once} />);
  fireEvent.click(screen.getByRole('button', { name: '梳理重点' }));
  expect(input.onChange).toHaveBeenLastCalledWith(once);
  expect(once.match(/请梳理这份资料/g)).toHaveLength(1);
});

it('回车提交，Shift+Enter 和输入法组合状态不提交', () => {
  const input = props();
  render(<LearningRequestComposer {...input} />);
  const editor = screen.getByRole('textbox', { name: '学习诉求' });
  fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(editor, { key: 'Enter', isComposing: true });
  expect(input.onSubmit).not.toHaveBeenCalled();
  fireEvent.keyDown(editor, { key: 'Enter' });
  expect(input.onSubmit).toHaveBeenCalledOnce();
});

it('按 Unicode 码点检查诉求上限，禁用时不可提交', () => {
  const input = props();
  const view = render(<LearningRequestComposer {...input} value={'😀'.repeat(4000)} />);
  expect((screen.getByRole('button', { name: '开始研读' }) as HTMLButtonElement).disabled).toBe(false);
  view.rerender(<LearningRequestComposer {...input} value={'😀'.repeat(4001)} />);
  expect((screen.getByRole('button', { name: '开始研读' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  expect(input.onSubmit).not.toHaveBeenCalled();
  view.rerender(<LearningRequestComposer {...input} disabled />);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
});

it.each(['', ' \n\t '])('没有调用方额外限制时，空白诉求也无法通过按钮、回车或表单提交', (value) => {
  const input = props();
  render(<LearningRequestComposer {...input} value={value} />);
  expect((screen.getByRole('button', { name: '开始研读' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '开始研读' }));
  const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.keyDown(editor, { key: 'Enter' });
  fireEvent.submit(editor.form!);
  expect(input.onSubmit).not.toHaveBeenCalled();
});

it('等待异步导入时显示状态并阻止重复导入和发送，失败后保留诉求并允许重选同一文件', async () => {
  const input = props();
  let finish!: (result: DocumentImportResult) => void;
  input.onImport.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const view = render(<LearningRequestComposer {...input} />);
  const file = new File(['正文'], '资料.txt');
  const upload = view.container.querySelector('input[type=file]')!;
  fireEvent.change(upload, { target: { files: [file] } });
  expect(screen.getByRole('status').textContent).toContain('正在读取文件');
  expect((screen.getByRole('button', { name: '上传学习资料' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: '开始研读' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(upload, { target: { files: [file] } });
  fireEvent.submit((screen.getByRole('textbox') as HTMLTextAreaElement).form!);
  expect(input.onImport).toHaveBeenCalledOnce();
  expect(input.onSubmit).not.toHaveBeenCalled();
  await act(async () => { finish({ ok: false, message: '编码无效，请使用 UTF-8 文件' }); });
  expect(screen.getByRole('alert').textContent).toContain('编码无效');
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(input.value);
  expect(screen.queryByRole('status')).toBeNull();
  await act(async () => { fireEvent.change(upload, { target: { files: [file] } }); });
  expect(input.onImport).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
  expect((screen.getByRole('button', { name: '开始研读' }) as HTMLButtonElement).disabled).toBe(false);
});

it('导入回调异常不会形成未处理拒绝，输入区直接显示错误并恢复上传入口', async () => {
  const input = props();
  input.onImport.mockRejectedValueOnce(new Error('文件读取失败'));
  const view = render(<LearningRequestComposer {...input} />);
  await act(async () => {
    fireEvent.change(view.container.querySelector('input[type=file]')!, {
      target: { files: [new File(['内容'], '资料.md')] },
    });
  });
  expect(screen.getByRole('alert').textContent).toBe('文件读取失败');
  expect((screen.getByRole('button', { name: '上传学习资料' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(input.value);
});
