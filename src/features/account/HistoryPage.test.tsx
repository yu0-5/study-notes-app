import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import HistoryPage from './HistoryPage';

const request = vi.fn<typeof fetch>();
const base = { documentId: 'a', updatedAt: '2026-04-28T12:00:00Z' };
const lesson = { ...base, kind: 'lesson', id: 'l', title: '无偏估计', goal: '推导证明' };
const report = { ...base, kind: 'report', id: 'r', title: '假设检验', goal: '复习易错点' };
const workspace = {
  documents: [{ id: 'a', title: '计量经济学', format: 'text' as const, content: '文字' },
    { id: 'b', title: '空白笔记', format: 'text' as const, content: '文字' }],
  notesById: { a: '我的笔记', b: '   ' },
};

beforeEach(() => { vi.stubGlobal('fetch', request.mockReset()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('历史加载失败可重试，按目标筛选并从详情恢复课堂', async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ items: [lesson, report], more: false }))
    .mockResolvedValueOnce(Response.json({ phase: 'presenting', step: 1, history: [],
      segments: [{ id: 'first', narration: '第一讲' }, { id: 'second', narration: '第二讲' }] }));
  const onContinue = vi.fn();
  render(<HistoryPage workspace={workspace} onNote={vi.fn()} onContinue={onContinue} />);
  fireEvent.click(await screen.findByText('重试'));
  await screen.findByText('假设检验');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '推导' } });
  expect(screen.queryByText('假设检验')).toBeNull();
  fireEvent.click(screen.getByText('无偏估计'));
  await screen.findByText('上次进度 2 / 2 段');
  fireEvent.click(screen.getByText('继续这堂课'));
  expect(onContinue).toHaveBeenCalledWith(lesson);
  expect(request.mock.calls[2][0]).toBe('/api/history/l');
});

it('保留已加载记录，分页读报告并打开非空笔记对应的资料', async () => {
  request.mockResolvedValueOnce(Response.json({ items: [lesson], more: true }))
    .mockResolvedValueOnce(Response.json({ items: [lesson, report], more: false }))
    .mockResolvedValueOnce(Response.json({ sections: [{ id: 'a', title: '显著性', markdown: '小结',
      citations: [{ evidence: { title: '复习讲义', page: 1 }, quote: '引用原文' }] }], limitations: [] }));
  const onNote = vi.fn();
  render(<HistoryPage workspace={workspace} onNote={onNote} onContinue={vi.fn()} />);
  fireEvent.click(await screen.findByText('加载更多'));
  await screen.findByText('假设检验');
  expect(request.mock.calls[1][0]).toBe('/api/history?offset=1');
  expect(screen.getByText('无偏估计')).toBeDefined();
  fireEvent.click(screen.getByText('假设检验'));
  await screen.findByText('引用原文');
  expect(screen.queryByText('继续这堂课')).toBeNull();
  fireEvent.click(screen.getByText('返回历史'));
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  expect(screen.queryByText('空白笔记')).toBeNull();
  fireEvent.click(screen.getByText('计量经济学'));
  expect(onNote).toHaveBeenCalledWith('a');
});

it('筛选无结果时显示空态，已完成的课堂不再提供续讲', async () => {
  request.mockResolvedValueOnce(Response.json({ items: [lesson], more: false }))
    .mockResolvedValueOnce(Response.json({ phase: 'completed', outcome: 'understood', step: 0, segments: [], history: [] }));
  render(<HistoryPage workspace={workspace} onNote={vi.fn()} onContinue={vi.fn()} />);
  await screen.findByText('无偏估计');
  fireEvent.click(screen.getByRole('button', { name: '研读' }));
  expect(screen.getByRole('status').textContent).toContain('没有匹配');
  fireEvent.click(screen.getByRole('button', { name: '课堂' }));
  fireEvent.click(screen.getByText('无偏估计'));
  await screen.findByText('理解检查通过');
  expect(screen.queryByText('继续这堂课')).toBeNull();
});

it('打开笔记时丢弃迟到的详情响应', async () => {
  let finish!: (result: Response) => void;
  request.mockResolvedValueOnce(Response.json({ items: [lesson], more: false }))
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<HistoryPage workspace={workspace} onNote={vi.fn()} onContinue={vi.fn()} />);
  fireEvent.click(await screen.findByText('无偏估计'));
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  await act(async () => { finish(Response.json({ phase: 'presenting', step: 0, history: [], segments: [] })); });
  expect(screen.getByText('计量经济学')).toBeDefined();
  expect(screen.queryByText('继续这堂课')).toBeNull();
});
