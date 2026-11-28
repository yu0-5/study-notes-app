import type { ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
    documents, projects: [{ id: 'p1', name: '项目一' }, { id: 'p2', name: '项目二' }],
    selectedId: 'b', importMessage: '', importDisabled: false, deleteDisabled: false,
    searchQuery: '', onSelect: vi.fn(), onImport: vi.fn(), onDelete: vi.fn(),
  };
}

it('按项目分组保持资料顺序，归属变化后刷新分组，当前项只有一个', () => {
  const input = props();
  const view = render(<DocumentSidebar {...input} />);
  const group = screen.getByText('项目一').closest('details')!;
  expect(within(group).getAllByRole('button', { name: /^资料/ }).map((button) => button.textContent))
    .toEqual(['资料 A', '资料 C']);
  expect(screen.getByRole('button', { name: '资料 B', current: true })).toBeDefined();
  expect(view.container.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
  view.rerender(<DocumentSidebar {...input} documents={documents.map((doc) => ({ ...doc, projectId: 'p2' }))} />);
  expect(within(screen.getByText('项目一').closest('details')!).queryByRole('button')).toBeNull();
  expect(screen.getByText('该项目暂无资料')).toBeDefined();
  expect(within(screen.getByText('项目二').closest('details')!).getAllByRole('button', { name: /^资料/ }))
    .toHaveLength(3);
});

it('未识别项目的资料归到其他项目，仍可选择、删除；新项目清单到来后归位', () => {
  const input = props();
  const orphan = { ...documents[0], id: 'orphan', projectId: 'p3', title: '旧项目资料' };
  const view = render(<DocumentSidebar {...input} documents={[...documents, orphan]} />);
  const fallback = screen.getByText('其他项目').closest('details')!;
  fireEvent.click(within(fallback).getByRole('button', { name: '旧项目资料' }));
  fireEvent.click(within(fallback).getByRole('button', { name: '删除资料：旧项目资料' }));
  expect(input.onSelect).toHaveBeenCalledWith('orphan');
  expect(input.onDelete).toHaveBeenCalledWith('orphan');
  view.rerender(<DocumentSidebar {...input} documents={[orphan]} projects={[...input.projects, { id: 'p3', name: '项目三' }]} />);
  expect(screen.queryByText('其他项目')).toBeNull();
  expect(within(screen.getByText('项目三').closest('details')!).getByRole('button', { name: '旧项目资料' })).toBeDefined();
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
