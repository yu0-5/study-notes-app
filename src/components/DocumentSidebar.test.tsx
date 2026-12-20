import type { ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StudyDocument } from '../types/document';
import { DocumentSidebar } from './DocumentSidebar';

afterEach(cleanup);

const documents: StudyDocument[] = [
  { id: 'a', projectId: 'p1', title: '资料 A', content: 'A', format: 'text' },
  { id: 'b', projectId: 'p2', title: '资料 B', content: 'B', format: 'text' },
  { id: 'c', projectId: 'p1', title: '资料 C', content: 'C', format: 'text' },
];
function props(): ComponentProps<typeof DocumentSidebar> {
  return {
    documents, selectedId: 'b', importMessage: '', importDisabled: false, deleteDisabled: false,
    searchQuery: '', onSelect: vi.fn(), onImport: vi.fn(), onDelete: vi.fn(),
  };
}

it('直接按顺序展示资料，不再显示固定项目分组，当前项只有一个', () => {
  const input = props();
  const view = render(<DocumentSidebar {...input} />);
  expect(screen.queryByText('默认项目')).toBeNull();
  expect(screen.getAllByRole('button', { name: /^资料 [ABC]$/ }).map(button => button.textContent))
    .toEqual(['资料 A', '资料 B', '资料 C']);
  expect(screen.getByRole('button', { name: '资料 B', current: true })).toBeDefined();
  expect(view.container.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
});

it('带旧 projectId 的资料仍可选择和删除', () => {
  const input = props();
  const orphan = { ...documents[0], id: 'orphan', projectId: 'removed-project', title: '旧项目资料' };
  render(<DocumentSidebar {...input} documents={[...documents, orphan]} />);
  fireEvent.click(screen.getByRole('button', { name: '旧项目资料' }));
  fireEvent.click(screen.getByRole('button', { name: '删除资料：旧项目资料' }));
  expect(input.onSelect).toHaveBeenCalledWith('orphan');
  expect(input.onDelete).toHaveBeenCalledWith('orphan');
});

it('禁用导入和删除时不触发操作，仍可选择资料', () => {
  const input = props();
  render(<DocumentSidebar {...input} importDisabled deleteDisabled />);
  expect((screen.getByLabelText('导入学习资料') as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '删除资料：资料 A' }));
  expect(input.onDelete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '资料 A' }));
  expect(input.onSelect).toHaveBeenCalledWith('a');
});
