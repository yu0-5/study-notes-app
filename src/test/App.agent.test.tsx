/// <reference types="node" />
import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App';
import { streamAgent } from '../services/agentApi';
import { finishAgent } from './agentFixture';
import type { StudyReport } from '../../shared/agent';
vi.mock('../services/agentApi', () => ({ streamAgent: vi.fn() }));
const source = 'Context 用于跨层级共享信息。';
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  localStorage.setItem('study-workspace-v1', JSON.stringify({ documents: [
    { id: 'a', title: '资料 A', content: '状态提升到公共父组件。', projectId: 'p', format: 'text' },
    { id: 'b', title: '资料 B', content: source, projectId: 'p', format: 'text' },
  ], notes: { a: 'A 笔记', b: 'B 笔记' } }));
  vi.mocked(streamAgent).mockReset().mockImplementation(async (input, _signal, onEvent) => {
    const doc = input.documents.find(d => d.id === 'b')!;
    const report: StudyReport = { title: '资料对比', limitations: [], sections: [{ id: 's', title: '核心结论', markdown: 'Context 适合跨层共享。', basis: 'source',
      citations: [{ evidenceId: 'e', quote: source, evidence: { evidenceId: 'e', documentId: 'b', title: doc.title, contentHash: doc.contentHash,
        chunkId: 'c', start: 0, end: source.length, lineStart: 1, lineEnd: 1, text: source } }] }] };
    return finishAgent(input, onEvent, report);
  });
});
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); window.getSelection()?.removeAllRanges(); });
it('多资料研读引用可核对，查看来源不改变笔记目标，选文只追加到主资料', async () => {
  const view = render(<App />); fireEvent.click(screen.getByRole('button', { name: '资料 A' }));
  fireEvent.click(screen.getByText('本次研读 · 1 份资料'));
  fireEvent.click(screen.getByRole('checkbox', { name: '资料 B' }));
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: '比较状态管理' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送' })); });
  expect(await screen.findByRole('heading', { name: '资料对比' })).toBeDefined();
  expect(vi.mocked(streamAgent).mock.calls[0][0].documents).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: '资料 B · 第 1 行' }));
  const citation = screen.getByRole('region', { name: '引用原文' });
  expect(within(citation).getByText(source)).toBeDefined();
  expect(citation.closest('.chat-messages')).not.toBeNull();
  expect(screen.getByRole('button', { name: '资料 B · 第 1 行' }).getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '关闭引用' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '资料 B · 第 1 行' }));
  expect(screen.queryByRole('region', { name: '引用原文' })).toBeNull();
  const original = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => ({ left: 80, bottom: 80, width: 100, height: 20 }) as DOMRect;
  try {
    const target = view.container.querySelector('.agent-report [data-note-selectable] .markdown-preview')!;
    const range = document.createRange(); range.selectNodeContents(target);
    window.getSelection()?.removeAllRanges(); window.getSelection()?.addRange(range); fireEvent.pointerUp(target);
    fireEvent.click(screen.getByRole('button', { name: '＋ 加入笔记' }));
    fireEvent.click(screen.getByRole('button', { name: '查看笔记' }));
    expect((screen.getByRole('textbox', { name: '我的笔记' }) as HTMLTextAreaElement).value).toContain('A 笔记\n\nContext');
    expect(JSON.parse(localStorage.getItem('study-workspace-v1')!).notes.b).toBe('B 笔记');
  } finally { Range.prototype.getBoundingClientRect = original; }
});
