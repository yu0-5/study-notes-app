/// <reference types="node" />
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App';
import { streamAgent } from '../services/agentApi';
import { finishAgent } from './agentFixture';
import { webcrypto } from 'node:crypto';

vi.mock('../services/agentApi', () => ({ streamAgent: vi.fn() }));
const source = '# 学习资料\n' + '原文内容。'.repeat(3700);
const request = '请从零解释文件里的知识，结合生活例子并给出场景题答案。';

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  localStorage.clear(); sessionStorage.clear();
  localStorage.setItem('study-workspace-v1', JSON.stringify({
    documents: [
      { id: 'a', projectId: 'project-default', title: '资料 A', content: source, format: 'markdown' },
      { id: 'b', projectId: 'project-default', title: '资料 B', content: 'B 正文', format: 'text' },
    ], notes: { a: '用户原有笔记' },
  }));
  vi.mocked(streamAgent).mockReset().mockImplementation(async (input, _signal, onEvent) => finishAgent(input, onEvent));
});
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); });

function openAndWrite() {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '资料 A' }));
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: request } });
}
async function send() {
  const previousCalls = vi.mocked(streamAgent).mock.calls.length;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送' })); });
  await waitFor(() => expect(streamAgent).toHaveBeenCalledTimes(previousCalls + 1));
  await waitFor(() => expect(screen.queryByRole('button', { name: '停止回答' })).toBeNull());
}

it('发送原文快照给 Agent，讲解与个人笔记分离，追问携带有界历史', async () => {
  openAndWrite();
  expect(screen.queryByText('原文范围')).toBeNull();
  expect(screen.queryByRole('button', { name: '生成笔记' })).toBeNull();
  expect(screen.queryByRole('button', { name: '确认本次生成输入' })).toBeNull();
  await send();
  expect(streamAgent).toHaveBeenCalledOnce();
  expect(vi.mocked(streamAgent).mock.calls[0][0]).toMatchObject({
    primaryDocumentId: 'a', documents: [expect.objectContaining({ id: 'a', normalizedContent: source })], goal: request, history: [],
  });
  expect(screen.getByRole('heading', { name: '核心原理' })).toBeDefined();
  expect(screen.getByRole('tab', { name: '快速解答' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('textbox', { name: '编辑候选正文' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: '我的笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  const note = screen.getByRole('textbox', { name: '我的笔记' }) as HTMLTextAreaElement;
  expect(note.value).toBe('用户原有笔记');
  fireEvent.change(note, { target: { value: '我理解后的重点：状态驱动界面。' } });
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '保存全部资料与笔记' }));
  expect(JSON.parse(localStorage.getItem('study-workspace-v1')!).notes.a).toBe('我理解后的重点：状态驱动界面。');
  fireEvent.click(screen.getByRole('tab', { name: '快速解答' }));
  expect(screen.getByRole('heading', { name: '核心原理' })).toBeDefined();
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: '继续解释第二个知识点' } });
  await send();
  expect(vi.mocked(streamAgent).mock.calls[1][0].history).toEqual([expect.objectContaining({ question: request, answer: expect.stringContaining('针对文件') })]);
  fireEvent.click(screen.getByRole('tab', { name: '我的笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect((screen.getByRole('textbox', { name: '我的笔记' }) as HTMLTextAreaElement).value).toBe('我理解后的重点：状态驱动界面。');
});

it('首页开始研读直接得到讲解，不出现中间确认或草稿步骤', async () => {
  render(<App />);
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: request } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '开始解答' })); });
  expect(streamAgent).toHaveBeenCalledOnce();
  expect(screen.getByRole('heading', { name: '核心原理' })).toBeDefined();
  expect(screen.queryByText('最近一次确认输入')).toBeNull();
  expect(screen.getByRole('button', { name: '资料' }).getAttribute('aria-expanded')).toBe('false');
});

it('首页选择互动讲解会带入问题，开课前不请求模型', async () => {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '互动讲解' }));
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: request } });
  fireEvent.click(screen.getByRole('button', { name: '进入课堂' }));
  expect(await screen.findByLabelText('你想弄懂哪个知识点？')).toHaveProperty('value', request);
  expect(streamAgent).not.toHaveBeenCalled();
});

it('可从解答带问题进课堂，切到笔记不丢讲解草稿', async () => {
  openAndWrite();
  await send();
  expect(screen.queryByText(/调用详情|执行步骤/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /分步讲解这个问题/ }));
  const goal = await screen.findByLabelText('你想弄懂哪个知识点？');
  expect(goal).toHaveProperty('value', request);
  fireEvent.change(goal, { target: { value: '换一个角度' } });
  fireEvent.click(screen.getByRole('tab', { name: '我的笔记' }));
  fireEvent.click(screen.getByRole('tab', { name: '互动讲解' }));
  expect(screen.getByLabelText('你想弄懂哪个知识点？')).toHaveProperty('value', '换一个角度');
  expect(streamAgent).toHaveBeenCalledOnce();
});

it('发送时收起资料栏并压缩追问区，生成期间仍可手动展开资料栏', async () => {
  let finish!: () => void;
  vi.mocked(streamAgent).mockImplementationOnce((input, _signal, onEvent) => new Promise(resolve => {
    finish = () => resolve(finishAgent(input, onEvent));
  }));
  openAndWrite();
  fireEvent.click(screen.getByRole('button', { name: '资料' }));
  expect(screen.getByRole('button', { name: '资料' }).getAttribute('aria-expanded')).toBe('true');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送' })); });
  await waitFor(() => expect(streamAgent).toHaveBeenCalledOnce());
  expect(screen.getByRole('button', { name: '资料' }).getAttribute('aria-expanded')).toBe('false');
  expect(screen.getByRole('textbox', { name: '学习诉求' }).closest('.request-entry--compact')).not.toBeNull();
  expect(screen.queryByRole('button', { name: '举例说明' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '资料' }));
  await act(async () => finish());
  expect(screen.getByRole('button', { name: '资料' }).getAttribute('aria-expanded')).toBe('true');
});

it('失败直接显示错误并可重试，不生成个人笔记或切换标签', async () => {
  vi.mocked(streamAgent).mockRejectedValueOnce(new Error('模型服务不可用'));
  openAndWrite(); await send();
  expect(screen.getByRole('alert').textContent).toBe('模型服务不可用');
  expect(screen.getByRole('tab', { name: '快速解答' }).getAttribute('aria-selected')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '资料' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试这条回答' })); });
  expect(streamAgent).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('heading', { name: '核心原理' })).toBeDefined();
  expect(screen.getByRole('button', { name: '资料' }).getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(screen.getByRole('tab', { name: '我的笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect((screen.getByRole('textbox', { name: '我的笔记' }) as HTMLTextAreaElement).value).toBe('用户原有笔记');
});

it('切换资料隔离讲解和输入，返回来源资料仍可继续阅读', async () => {
  openAndWrite(); await send();
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: '下一问草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '资料' }));
  fireEvent.click(screen.getByRole('button', { name: '资料 B' }));
  expect(screen.queryByRole('heading', { name: '核心原理' })).toBeNull();
  expect((screen.getByRole('textbox', { name: '学习诉求' }) as HTMLTextAreaElement).value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: '资料 A' }));
  expect(screen.getByRole('heading', { name: '核心原理' })).toBeDefined();
  expect((screen.getByRole('textbox', { name: '学习诉求' }) as HTMLTextAreaElement).value).toBe('下一问草稿');
});
