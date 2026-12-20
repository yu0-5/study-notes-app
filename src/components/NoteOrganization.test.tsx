import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NoteOrganization } from './NoteOrganization';
import { streamNoteOrganization } from '../services/noteOrganizationApi';
vi.mock('../services/noteOrganizationApi', () => ({ streamNoteOrganization: vi.fn() }));
const props = () => ({ documentId: 'a', title: '资料', note: '摘录甲\n\n摘录乙', disabled: false, onChange: vi.fn() });
beforeEach(() => vi.mocked(streamNoteOrganization).mockReset().mockResolvedValue({ model: 'm', content: '# 重点\n\n- 摘录甲\n- 摘录乙' }));
afterEach(cleanup);
it('只整理现有笔记，不自动覆盖；确认后可以撤销', async () => {
  const input = props(); const view = render(<NoteOrganization {...input} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'AI 整理' })); });
  expect(streamNoteOrganization).toHaveBeenCalledWith(expect.objectContaining({ sourceText: input.note, history: [] }), expect.any(AbortSignal), expect.any(Function));
  expect(input.onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '确认替换笔记' }));
  const next = input.onChange.mock.calls[0][0];
  view.rerender(<NoteOrganization {...input} note={next} />);
  fireEvent.click(screen.getByRole('button', { name: '撤销本次整理' }));
  expect(input.onChange.mock.calls[1][0]).toBe(input.note);
});
it('整理期间新增摘录后，旧结果无法覆盖新笔记', async () => {
  const input = props(); const view = render(<NoteOrganization {...input} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'AI 整理' })); });
  view.rerender(<NoteOrganization {...input} note={input.note + '\n\n新摘录'} />);
  expect(screen.getByRole('alert').textContent).toContain('笔记已更新');
  fireEvent.click(screen.getByRole('button', { name: '确认替换笔记' }));
  expect(input.onChange).not.toHaveBeenCalled();
});
it('失败保留原笔记，卸载取消请求', async () => {
  const input = props(); vi.mocked(streamNoteOrganization).mockRejectedValueOnce(new Error('模型忙碌'));
  const view = render(<NoteOrganization {...input} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'AI 整理' })); });
  expect(screen.getByRole('alert').textContent).toBe('模型忙碌'); expect(input.onChange).not.toHaveBeenCalled();
  vi.mocked(streamNoteOrganization).mockImplementationOnce(() => new Promise(() => {}));
  fireEvent.click(screen.getByRole('button', { name: 'AI 整理' }));
  const signal = vi.mocked(streamNoteOrganization).mock.calls[1][1]; view.unmount(); expect(signal.aborted).toBe(true);
});
