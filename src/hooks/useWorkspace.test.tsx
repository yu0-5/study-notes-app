import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWorkspace } from './useWorkspace';
import { updatePdfs } from '../services/pdfStorage';

vi.mock('../services/pdfStorage', () => ({ updatePdfs: vi.fn() }));
vi.mock('../services/pdfDocument', () => ({ extractPdf: async () => '第一页\f第二页' }));

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  localStorage.setItem('study-workspace-v1', JSON.stringify({
    documents: [{ id: 'a', title: '资料 A', content: 'A', format: 'text' }], notes: {},
  }));
});
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); });

it('刷新后恢复上次选中的资料，而不是回到列表第一份', () => {
  localStorage.setItem('study-workspace-v1', JSON.stringify({
    documents: [
      { id: 'a', title: '资料 A', content: 'A', format: 'text' },
      { id: 'b', title: '资料 B', content: 'B', format: 'text' },
    ],
    notes: {},
  }));
  const first = renderHook(useWorkspace);
  expect(first.result.current.selectedId).toBe('a');
  act(() => { first.result.current.selectDocument('b'); });
  first.unmount();
  const restored = renderHook(useWorkspace);
  expect(restored.result.current.selectedId).toBe('b');
  // 会话里保存的资料已被删除时回退到现有资料。
  sessionStorage.setItem('study-selected-document', JSON.stringify('deleted'));
  restored.unmount();
  expect(renderHook(useWorkspace).result.current.selectedId).toBe('a');
});

it('保存失败保留内容与未保存状态，重试成功才更新已保存快照', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const chat = renderHook(useWorkspace);
  const id = chat.result.current.selectedId;
  act(() => { chat.result.current.updateDocumentNote(id, '待保存内容'); });
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('存储空间不足', 'QuotaExceededError');
  });
  await act(async () => { await chat.result.current.saveNotes(); });
  expect(chat.result.current.hasUnsavedChanges).toBe(true);
  expect(chat.result.current.note).toBe('待保存内容');
  expect(chat.result.current.saveMessage).toContain('保存失败');
  setItem.mockRestore();
  await act(async () => { await chat.result.current.saveNotes(); });
  expect(chat.result.current.hasUnsavedChanges).toBe(false);
  chat.unmount();
  const reloaded = renderHook(useWorkspace);
  expect(reloaded.result.current.notesById[id]).toBe('待保存内容');
});

it('损坏的存储进入保护态，编辑和保存不会覆盖原数据', () => {
  const original = '{invalid-json';
  localStorage.setItem('study-workspace-v1', original);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const workspace = renderHook(useWorkspace);
  expect(workspace.result.current.loadError).not.toBe('');
  act(() => {
    expect(workspace.result.current.updateDocumentNote(workspace.result.current.selectedId, '覆盖'))
      .toBe(false);
    workspace.result.current.saveNotes();
  });
  expect(localStorage.getItem('study-workspace-v1')).toBe(original);
});

it('PDF 原件已写入但清单保存失败时回滚新增原件，重试可恢复两页内容', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const update = vi.mocked(updatePdfs).mockReset().mockResolvedValue(undefined);
  const { result, unmount } = renderHook(useWorkspace);
  const file = new File(['%PDF-1.7'], '讲义.PDF');
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(8) });
  await act(async () => { expect((await result.current.importDocument(file)).ok).toBe(true); });
  const id = result.current.selectedId;
  expect(update).not.toHaveBeenCalled();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
    throw new DOMException('存储空间不足', 'QuotaExceededError');
  });
  await act(async () => { await result.current.saveNotes(); });
  expect(update).toHaveBeenNthCalledWith(1, new Map([[id, file]]), []);
  expect(update).toHaveBeenNthCalledWith(2, new Map(), [id]);
  expect(result.current.hasUnsavedChanges).toBe(true);
  expect(result.current.pdfFiles.get(id)).toBe(file);
  await act(async () => { await result.current.saveNotes(); });
  expect(update).toHaveBeenNthCalledWith(3, new Map([[id, file]]), []);
  expect(result.current.hasUnsavedChanges).toBe(false);
  unmount();
  expect(renderHook(useWorkspace).result.current.selectedDocument).toMatchObject({
    id, format: 'pdf', content: '第一页\f第二页',
  });
});

it('删除 PDF 后清单保存失败保留旧原件，仅在重试成功后清理', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const update = vi.mocked(updatePdfs).mockReset().mockResolvedValue(undefined);
  const original = JSON.stringify({
    documents: [{ id: 'lecture', title: '讲义', content: '示例', format: 'pdf' }],
    notes: { lecture: '要点' },
  });
  localStorage.setItem('study-workspace-v1', original);
  const { result } = renderHook(useWorkspace);
  act(() => { result.current.deleteDocument('lecture'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
    throw new DOMException('存储空间不足', 'QuotaExceededError');
  });
  await act(async () => { await result.current.saveNotes(); });
  expect(update).not.toHaveBeenCalled();
  expect(localStorage.getItem('study-workspace-v1')).toBe(original);
  await act(async () => { await result.current.saveNotes(); });
  expect(update).toHaveBeenCalledWith(new Map(), ['lecture']);
  expect(result.current.hasUnsavedChanges).toBe(false);
});

it('检测到其他标签页已保存后拒绝覆盖，保留本页修改', async () => {
  const first = renderHook(useWorkspace);
  const id = first.result.current.selectedId;
  act(() => { first.result.current.updateDocumentNote(id, '标签页 A 的笔记'); });
  await act(async () => { expect(await first.result.current.saveNotes()).toBe(true); });
  expect(first.result.current.hasUnsavedChanges).toBe(false);

  // 标签页 B 在 A 保存后打开，读取到 revision=1 的快照。
  const second = renderHook(useWorkspace);
  expect(second.result.current.note).toBe('标签页 A 的笔记');
  act(() => { second.result.current.updateDocumentNote(id, '标签页 B 的笔记'); });

  // 标签页 A 再次保存，推进存档版本；B 的快照随即过期。
  act(() => { first.result.current.updateDocumentNote(id, '标签页 A 的第二次修改'); });
  await act(async () => { expect(await first.result.current.saveNotes()).toBe(true); });

  await act(async () => { expect(await second.result.current.saveNotes()).toBe(false); });
  const saved = JSON.parse(localStorage.getItem('study-workspace-v1')!);
  expect(saved.notes[id]).toBe('标签页 A 的第二次修改');
  expect(second.result.current.note).toBe('标签页 B 的笔记');
  expect(second.result.current.hasUnsavedChanges).toBe(true);
  expect(second.result.current.loadError).toBe('');
  expect(second.result.current.saveConflict).toContain('另一个标签页');
  expect(second.result.current.saveMessage).toContain('另一个标签页');

  // 模拟浏览器向 B 派发 storage 事件，也会进入冲突保护态。
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'study-workspace-v1', storageArea: localStorage,
    }));
  });
  expect(second.result.current.loadError).toBe('');
  expect(second.result.current.saveConflict).toContain('另一个标签页');
});

it('旧页面在 PDF 等待期间直接提交时，最终复核仍保护其笔记并清理未引用原件', async () => {
  let release!: () => void;
  const update = vi.mocked(updatePdfs).mockReset().mockImplementationOnce(() => new Promise<undefined>(resolve => { release = () => resolve(undefined); })).mockResolvedValue(undefined);
  const first = renderHook(useWorkspace);
  const file = new File(['%PDF-1.7'], '并发讲义.pdf');
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(8) });
  await act(async () => { expect((await first.result.current.importDocument(file)).ok).toBe(true); });
  let saved = true;
  await act(async () => { void first.result.current.saveNotes().then(value => { saved = value; }); });
  await waitFor(() => expect(update).toHaveBeenCalledOnce());
  const external = JSON.parse(localStorage.getItem('study-workspace-v1')!);
  external.notes.a = '另一页已提交的笔记';
  external.revision = 1;
  localStorage.setItem('study-workspace-v1', JSON.stringify(external));
  await act(async () => { release(); await Promise.resolve(); });
  await waitFor(() => expect(saved).toBe(false));
  const stored = JSON.parse(localStorage.getItem('study-workspace-v1')!);
  expect(stored.notes.a).toBe('另一页已提交的笔记');
  expect(stored.documents).toHaveLength(1);
  expect(first.result.current.saveConflict).toContain('另一个标签页');
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.calls[1][0].size).toBe(0);
  expect(update.mock.calls[1][1]).toHaveLength(1);
});

it('PDF 异步写入与另一标签页保存处于同一互斥边界，不用旧快照覆盖笔记', async () => {
  let release!: () => void;
  const update = vi.mocked(updatePdfs).mockReset().mockImplementation(() => new Promise<undefined>(resolve => { release = () => resolve(undefined); }));
  let tail: Promise<unknown> = Promise.resolve();
  const request = vi.fn((_name: string, _options: unknown, operation: () => Promise<boolean>) => {
    const result = tail.then(operation);
    tail = result.catch(() => undefined);
    return result;
  });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
  try {
    const first = renderHook(useWorkspace);
    const second = renderHook(useWorkspace);
    const file = new File(['%PDF-1.7'], '新讲义.pdf');
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(8) });
    await act(async () => { expect((await first.result.current.importDocument(file)).ok).toBe(true); });
    act(() => { second.result.current.updateDocumentNote('a', '标签页 B 的笔记'); });

    let firstResult = false;
    let secondResult = true;
    await act(async () => { void first.result.current.saveNotes().then(value => { firstResult = value; }); });
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    await act(async () => { void second.result.current.saveNotes().then(value => { secondResult = value; }); });
    await act(async () => { release(); await Promise.resolve(); });
    await waitFor(() => { expect(firstResult).toBe(true); expect(secondResult).toBe(false); });

    const saved = JSON.parse(localStorage.getItem('study-workspace-v1')!);
    expect(saved.notes.a ?? '').not.toBe('标签页 B 的笔记');
    expect(saved.documents.some((d: { format: string }) => d.format === 'pdf')).toBe(true);
    expect(second.result.current.note).toBe('标签页 B 的笔记');
    expect(second.result.current.saveConflict).toContain('另一个标签页');
  } finally {
    Reflect.deleteProperty(navigator, 'locks');
  }
});
