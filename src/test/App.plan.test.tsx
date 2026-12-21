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

async function preview() {
  fireEvent.click(button('计划'));
  const goal = await screen.findByLabelText('学习目标');
  fireEvent.change(goal, { target: { value: '掌握 TCP' } });
  expect(loadWorkspace().plan).toBeUndefined();
  expect(screen.getByText(/3 个待办/)).toBeDefined();
}

it('计划预览不落库，确认后可在研读中标记完成并从首页恢复', async () => {
  const view = render(<App />);
  await preview();
  fireEvent.click(button('确认创建'));
  fireEvent.click(await screen.findByRole('button', { name: /开始学习/ }));
  const draft = screen.getByRole('textbox', { name: '学习诉求' }) as HTMLTextAreaElement;
  expect(draft.value).toContain('掌握 TCP');
  fireEvent.change(draft, { target: { value: '自己写的问题' } });
  fireEvent.click(button(/完成任务/));
  await screen.findByText(/已完成 1 \/ 3/);
  expect(loadWorkspace().plan?.units[0].completedOn).toBeTruthy();
  fireEvent.click(button(/提前学习/));
  expect(screen.getByRole('textbox', { name: '学习诉求' })).toHaveProperty('value', '自己写的问题');
  expect(fetch).not.toHaveBeenCalled();
  view.unmount();
  render(<App />);
  // 刷新后恢复上次的工作台视图与草稿，不再强制回到首页。
  expect(screen.getByRole('textbox', { name: '学习诉求' })).toHaveProperty('value', '自己写的问题');
  fireEvent.click(button('计划'));
  fireEvent.click(await screen.findByRole('checkbox', { name: /梳理重点/ }));
  await waitFor(() => expect(loadWorkspace().plan?.units[0].completedOn).toBeUndefined());
  expect(loadWorkspace().notes.a).toBe('已有笔记');
});

it('存储失败不展示成功进度，保留可重试的预览', async () => {
  render(<App />);
  await preview();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
  fireEvent.click(button('确认创建'));
  await screen.findByText(/原计划未变/);
  expect(loadWorkspace().plan).toBeUndefined();
  fireEvent.click(button('确认创建'));
  await screen.findByText('计划已保存');
  expect(loadWorkspace().plan?.goal).toBe('掌握 TCP');
});

it('损坏的计划不会阻断资料和笔记恢复', () => {
  localStorage.setItem(key, JSON.stringify({ ...workspace, plan: { units: 'invalid' } }));
  const stored = loadWorkspace();
  expect(stored.error).toBe('');
  expect(stored.planWarning).toContain('不完整');
  expect(stored.plan).toBeUndefined();
  expect(stored.notes.a).toBe('已有笔记');
});
