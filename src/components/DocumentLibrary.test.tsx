import { useState, type ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StudyDocument } from '../types/document';
import { DocumentLibrary } from './DocumentLibrary';

afterEach(cleanup);

const documents: StudyDocument[] = [
  { id: 'a', projectId: 'legacy-project', title: 'React 学习', content: 'A', format: 'text' },
  { id: 'b', projectId: 'legacy-project', title: 'TypeScript 学习', content: 'B', format: 'text' },
];
function props(): ComponentProps<typeof DocumentLibrary> {
  return {
    documents, selectedId: 'a', searchQuery: '', importMessage: '', isOpen: true,
    disabled: false, onClose: vi.fn(), onSearchChange: vi.fn(), onSelect: vi.fn(),
    onImport: vi.fn(), onDelete: vi.fn(),
  };
}

it('规范化搜索不改原始输入；过滤当前项后不改变选中资料，清空后恢复当前标记', () => {
  const input = props();
  function Library() {
    const [query, setQuery] = useState('');
    return <DocumentLibrary {...input} searchQuery={query} onSearchChange={setQuery} />;
  }
  render(<Library />);
  expect(screen.getByRole('button', { name: 'React 学习', current: true })).toBeDefined();
  const search = screen.getByRole('searchbox') as HTMLInputElement;
  fireEvent.change(search, { target: { value: '  TYPESCRIPT  ' } });
  expect(search.value).toBe('  TYPESCRIPT  ');
  expect(screen.getByRole('button', { name: 'TypeScript 学习' }).getAttribute('aria-current')).toBeNull();
  expect(screen.queryByRole('button', { name: 'React 学习' })).toBeNull();
  expect(input.onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '清空搜索' }));
  expect(screen.getByRole('button', { name: 'React 学习', current: true })).toBeDefined();
});

it.each([
  { searchQuery: '', documents: [], message: '暂无资料，请先导入' },
  { searchQuery: '找不到', documents, message: '没有匹配的资料，请更换关键词' },
])('全局空状态只出现一次：$message', ({ searchQuery, documents: sources, message }) => {
  render(<DocumentLibrary {...props()} searchQuery={searchQuery} documents={sources} />);
  expect(screen.getAllByText(message)).toHaveLength(1);
  expect(screen.queryByText('该项目没有匹配的资料')).toBeNull();
  expect(screen.getByText('显示 0 份资料')).toBeDefined();
});

it('资料更新后刷新搜索结果，收起再打开保留受控搜索词', () => {
  const input = { ...props(), searchQuery: '  react  ' };
  const view = render(<DocumentLibrary {...input} />);
  view.rerender(<DocumentLibrary {...input} isOpen={false} />);
  expect(screen.queryByRole('searchbox')).toBeNull();
  const added = { ...documents[0], id: 'c', title: 'React 进阶' };
  view.rerender(<DocumentLibrary {...input} documents={[...documents, added]} />);
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('  react  ');
  expect(screen.getByRole('button', { name: 'React 进阶' })).toBeDefined();
  expect(screen.getByText('显示 2 份资料')).toBeDefined();
});

it('直接按顺序展示资料，不再显示固定项目分组，当前项只有一个', () => {
  const input = { ...props(), selectedId: 'b' };
  const third = { ...documents[0], id: 'c', title: 'React 进阶' };
  const view = render(<DocumentLibrary {...input} documents={[...documents, third]} />);
  expect(screen.queryByText('默认项目')).toBeNull();
  expect(screen.getAllByRole('button', { name: /^(React|TypeScript) (学习|进阶)$/ }).map(button => button.textContent))
    .toEqual(['React 学习', 'TypeScript 学习', 'React 进阶']);
  expect(screen.getByRole('button', { name: 'TypeScript 学习', current: true })).toBeDefined();
  expect(view.container.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
});

it('带旧 projectId 的资料仍可选择和删除', () => {
  const input = props();
  const orphan = { ...documents[0], id: 'orphan', projectId: 'removed-project', title: '旧项目资料' };
  render(<DocumentLibrary {...input} documents={[...documents, orphan]} />);
  fireEvent.click(screen.getByRole('button', { name: '旧项目资料' }));
  fireEvent.click(screen.getByRole('button', { name: '删除资料：旧项目资料' }));
  expect(input.onSelect).toHaveBeenCalledWith('orphan');
  expect(input.onDelete).toHaveBeenCalledWith('orphan');
});

it('禁用导入和删除时不触发操作，仍可选择资料', () => {
  const input = props();
  render(<DocumentLibrary {...input} disabled />);
  expect((screen.getByLabelText('导入学习资料') as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '删除资料：React 学习' }));
  expect(input.onDelete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'React 学习' }));
  expect(input.onSelect).toHaveBeenCalledWith('a');
});
