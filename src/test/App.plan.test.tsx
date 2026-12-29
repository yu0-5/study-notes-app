import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App';
import { loadWorkspace } from '../services/workspaceStorage';

const key = 'study-workspace-v1';
const workspace = { documents: [{ id: 'a', title: '网络讲义', content: 'TCP', format: 'text' }], notes: { a: '已有笔记' } };
const button = (name: string | RegExp) => screen.getByRole('button', { name });
beforeEach(() => {
  localStorage.setItem(key, JSON.stringify(workspace));
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('排期不应请求模型'); }));
});
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); });

it.each(['plan', 'cards'])('旧入口 %s 回到首页，修改笔记不清空既有的计划或闪卡', async saved => {
  const day = '2026-12-21';
  const plan = { goal: '学会 TCP', start: day, deadline: day, dailyMinutes: 15,
    units: [{ id: 'one', documentId: 'a', day, stage: 'learn' }] };
  const cards = [{ id: crypto.randomUUID(), documentId: 'a', front: '网络协议', back: 'TCP', quote: 'TCP' }];
  sessionStorage.setItem('study-view', JSON.stringify(saved));
  localStorage.setItem(key, JSON.stringify({ ...workspace, plan, cards }));
  render(<App />);
  expect(screen.queryByRole('button', { name: '计划' })).toBeNull();
  expect(screen.queryByRole('button', { name: '复习' })).toBeNull();
  expect(screen.queryByText(plan.goal)).toBeNull();
  fireEvent.click(button('网络讲义'));
  expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['快速解答', '互动讲解', '我的笔记']);
  fireEvent.click(screen.getByRole('tab', { name: '我的笔记' }));
  fireEvent.change(screen.getByRole('textbox', { name: '我的笔记' }), { target: { value: '已更新' } });
  fireEvent.click(button('保存资料与笔记'));
  await waitFor(() => expect(loadWorkspace().notes.a).toBe('已更新'));
  expect(loadWorkspace().plan).toMatchObject(plan);
  expect(loadWorkspace().cards).toMatchObject(cards);
  expect(fetch).not.toHaveBeenCalled();
});

it('损坏的计划不会阻断资料和笔记恢复', () => {
  localStorage.setItem(key, JSON.stringify({ ...workspace, plan: { units: 'invalid' } }));
  const stored = loadWorkspace();
  expect(stored.error).toBe('');
  expect(stored.planWarning).toContain('不完整');
  expect(stored.plan).toBeUndefined();
  expect(stored.notes.a).toBe('已有笔记');
});
