import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadWorkspace, saveWorkspace, workspaceChangedSince, workspaceRevision } from './workspaceStorage';

beforeEach(() => { localStorage.clear(); });
afterEach(() => { localStorage.clear(); });

it('本地仍可读取正文，迁移时阻止静默丢弃损坏的 PDF 校对信息', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const saved = JSON.stringify({ documents: [
    { id: 'paper', format: 'pdf', title: '合成讲义', content: '正文', pdfReview: '损坏' },
  ], notes: {} });
  localStorage.setItem('study-workspace-v1', saved);
  expect(loadWorkspace().documents[0].content).toBe('正文');
  expect(loadWorkspace(true).error).not.toBe('');
  expect(localStorage.getItem('study-workspace-v1')).toBe(saved);
});

it('读取旧版笔记，兼容缺少 format 或带旧 projectId 的资料', () => {
  localStorage.setItem('study-notes', JSON.stringify({ 'doc-1': '旧笔记' }));
  expect(loadWorkspace().notes['doc-1']).toBe('旧笔记');
  localStorage.setItem('study-workspace-v1', JSON.stringify({
    documents: [{ id: 'legacy', title: '旧资料', content: '旧正文' }], notes: {},
  }));
  expect(loadWorkspace().documents[0]).toMatchObject({
    id: 'legacy', format: 'text',
  });
});

it.each([
  { documents: [], notes: { a: 123 } },
  { documents: [{ id: 'a', title: '资料', content: 123 }], notes: {} },
  { documents: [
    { id: 'a', title: '一', content: '一' },
    { id: 'a', title: '二', content: '二' },
  ], notes: {} },
])('运行时拒绝格式错误、数值型笔记或重复 ID 的工作台数据', (invalid) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.setItem('study-workspace-v1', JSON.stringify(invalid));
  expect(loadWorkspace().error).not.toBe('');
});

it('每次保存自增修订号，其他标签页的新写入会被识别', () => {
  expect(workspaceRevision(localStorage.getItem('study-workspace-v1'))).toBe(0);
  expect(workspaceChangedSince(0)).toBe(false);
  expect(saveWorkspace([], { a: 'A 的笔记' })).toBe(1);
  expect(loadWorkspace().revision).toBe(1);
  // 模拟另一标签页在旧快照基础上保存，修订号再次前进。
  expect(saveWorkspace([], { a: 'B 的笔记' })).toBe(2);
  expect(workspaceChangedSince(1)).toBe(true);
  expect(workspaceChangedSince(2)).toBe(false);
});

it('存储写入失败返回 null，不推进修订号，旧数据保持不变', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('存储空间不足', 'QuotaExceededError');
  });
  expect(saveWorkspace([], {})).toBeNull();
  expect(localStorage.getItem('study-workspace-v1')).toBeNull();
  setItem.mockRestore();
});
