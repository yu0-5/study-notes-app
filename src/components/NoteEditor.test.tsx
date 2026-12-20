import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NoteEditor } from './NoteEditor';
import type { NoteExportResult } from '../utils/noteExport';
import { streamNoteOrganization } from '../services/noteOrganizationApi';

vi.mock('../services/noteOrganizationApi', () => ({ streamNoteOrganization: vi.fn() }));
beforeEach(() => vi.mocked(streamNoteOrganization).mockReset().mockResolvedValue({ model: 'm', content: '# 整理后的笔记\n\n- 重点甲\n- 重点乙' }));

afterEach(cleanup);

function props() {
  return {
    documentId: 'a', documentTitle: '资料 A', note: '# 我的笔记',
    loadError: '', editDisabled: false, saveDisabled: false,
    saveMessage: '有修改尚未保存', exportDisabledReason: '',
    onNoteChange: vi.fn(), onSave: vi.fn(),
    onExport: vi.fn<() => NoteExportResult>(() => ({ ok: true, fileName: '资料A.md' })),
  };
}

it('保存、导出及保存状态只在笔记页显示，切回编辑后隐藏', () => {
  const input = props();
  render(<NoteEditor {...input} />);
  expect(screen.queryByRole('button', { name: '导出 Markdown' })).toBeNull();
  expect(screen.queryByRole('button', { name: '保存全部资料与笔记' })).toBeNull();
  expect(screen.queryByText('有修改尚未保存')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '导出 Markdown' }));
  expect(input.onExport).toHaveBeenCalledOnce();
  expect(input.onSave).not.toHaveBeenCalled();
  expect(screen.getByText('已发起下载：资料A.md')).toBeDefined();
  expect(screen.getByText('有修改尚未保存')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect(screen.queryByRole('button', { name: '导出 Markdown' })).toBeNull();
  expect(screen.queryByRole('button', { name: '保存全部资料与笔记' })).toBeNull();
  expect(screen.queryByText('有修改尚未保存')).toBeNull();
});

it.each([
  '先写下一些笔记再导出',
  '请选择资料后导出笔记',
  '读取异常尚未解决，暂时无法导出笔记',
  '正在导入资料，请稍后导出笔记',
])('不可导出时禁用按钮并说明原因：%s', (reason) => {
  const input = props();
  render(<NoteEditor {...input} exportDisabledReason={reason} />);
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  const button = screen.getByRole('button', { name: '导出 Markdown' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText(reason)).toBeDefined();
  fireEvent.click(button);
  expect(input.onExport).not.toHaveBeenCalled();
});

it('没有资料 ID 时不会执行导出', () => {
  const input = props();
  render(<NoteEditor {...input} documentId={null} />);
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '导出 Markdown' }));
  expect(input.onExport).not.toHaveBeenCalled();
});

it('导出反馈不串资料，正文改变后隐藏过期反馈', () => {
  const input = props();
  const view = render(<NoteEditor {...input} />);
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '导出 Markdown' }));
  view.rerender(<NoteEditor {...input} documentId="b" documentTitle="资料 B" />);
  expect(screen.queryByText('已发起下载：资料A.md')).toBeNull();
  view.rerender(<NoteEditor {...input} note="修改后的正文" />);
  expect(screen.queryByText('已发起下载：资料A.md')).toBeNull();
});

it('导出失败显示错误，但保留编辑器内容', () => {
  const input = props();
  input.onExport.mockReturnValue({ ok: false, message: '导出失败，请重试' });
  render(<NoteEditor {...input} />);
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '导出 Markdown' }));
  expect(screen.getByRole('alert').textContent).toBe('导出失败，请重试');
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect((screen.getByRole('textbox', { name: '我的笔记' }) as HTMLTextAreaElement).value)
    .toBe(input.note);
});

function EditableNotes() {
  const [note, setNote] = useState('摘录甲\n\n摘录乙');
  return <NoteEditor {...props()} note={note} onNoteChange={setNote} />;
}
it('AI 整理自动进入笔记页，编辑页不堆叠结果；切换保留候选，确认和撤销均生效', async () => {
  const view = render(<EditableNotes />);
  expect(screen.queryByRole('button', { name: '预览' })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'AI 整理' })); });
  expect(screen.getByRole('button', { name: '笔记', pressed: true })).toBeDefined();
  expect(screen.queryByRole('button', { name: 'AI 整理' })).toBeNull();
  expect(screen.queryByRole('region', { name: '笔记整理操作' })).toBeNull();
  expect(screen.queryByRole('textbox', { name: '我的笔记' })).toBeNull();
  expect(view.container.querySelector('.note-reading-page')?.contains(screen.getByRole('heading', { name: '整理结果' }))).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect(screen.getByRole('button', { name: 'AI 整理' })).toBeDefined();
  expect((screen.getByRole('textbox', { name: '我的笔记' }) as HTMLTextAreaElement).value).toBe('摘录甲\n\n摘录乙');
  expect(screen.queryByRole('heading', { name: '整理结果' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '确认替换笔记' }));
  expect(screen.getByRole('heading', { name: '整理后的笔记' })).toBeDefined();
  expect(screen.queryByRole('button', { name: 'AI 整理' })).toBeNull();
  expect(screen.queryByRole('heading', { name: '整理结果' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '撤销本次整理' }));
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect((screen.getByRole('textbox', { name: '我的笔记' }) as HTMLTextAreaElement).value).toBe('摘录甲\n\n摘录乙');
});
it('切回编辑新增内容后，笔记页的旧整理结果不能覆盖新内容', async () => {
  render(<EditableNotes />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'AI 整理' })); });
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  fireEvent.change(screen.getByRole('textbox', { name: '我的笔记' }), { target: { value: '新增内容' } });
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  expect(screen.getByRole('alert').textContent).toContain('笔记已更新');
  expect((screen.getByRole('button', { name: '确认替换笔记' }) as HTMLButtonElement).disabled).toBe(true);
});
