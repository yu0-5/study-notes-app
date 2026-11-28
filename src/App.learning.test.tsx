import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { streamStudyChat } from './services/studyChatApi';

vi.mock('./services/studyChatApi', () => ({ streamStudyChat: vi.fn() }));
const source = '# 学习资料\n' + '原文内容。'.repeat(3700);
const explanation = '## 核心原理\n\n这是针对文件的讲解，先理解再整理。';
const request = '请从零解释文件里的知识，结合生活例子并给出场景题答案。';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('study-workspace-v1', JSON.stringify({
    documents: [
      { id: 'a', projectId: 'project-default', title: '资料 A', content: source, format: 'markdown' },
      { id: 'b', projectId: 'project-default', title: '资料 B', content: 'B 正文', format: 'text' },
    ], notes: { a: '用户原有笔记' },
  }));
  vi.mocked(streamStudyChat).mockReset().mockImplementation(async (_input, _signal, delta) => {
    delta(explanation);
    return { model: 'test-model', content: explanation };
  });
});
afterEach(() => { cleanup(); localStorage.clear(); });

function openAndWrite() {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '资料 A' }));
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: request } });
}
async function send() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送' })); });
}

it('直接发送整个长文件及诉求，讲解留在 AI 助手，个人笔记只有用户自行编辑的内容', async () => {
  openAndWrite();
  expect(screen.queryByText('原文范围')).toBeNull();
  expect(screen.queryByRole('button', { name: '生成笔记' })).toBeNull();
  expect(screen.queryByRole('button', { name: '确认本次生成输入' })).toBeNull();
  await send();
  expect(streamStudyChat).toHaveBeenCalledOnce();
  expect(vi.mocked(streamStudyChat).mock.calls[0][0]).toMatchObject({
    documentId: 'a', sourceText: source, question: request, history: [],
  });
  expect(screen.getByRole('heading', { name: '核心原理' })).toBeDefined();
  expect(screen.getByRole('tab', { name: 'AI 助手' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('textbox', { name: '编辑候选正文' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: '我的笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  const note = screen.getByRole('textbox', { name: '我的笔记' }) as HTMLTextAreaElement;
  expect(note.value).toBe('用户原有笔记');
  fireEvent.change(note, { target: { value: '我理解后的重点：状态驱动界面。' } });
  fireEvent.click(screen.getByRole('button', { name: '笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '保存全部资料与笔记' }));
  expect(JSON.parse(localStorage.getItem('study-workspace-v1')!).notes.a).toBe('我理解后的重点：状态驱动界面。');
  fireEvent.click(screen.getByRole('tab', { name: 'AI 助手' }));
  expect(screen.getByRole('heading', { name: '核心原理' })).toBeDefined();
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: '继续解释第二个知识点' } });
  await send();
  expect(vi.mocked(streamStudyChat).mock.calls[1][0].history).toEqual([{ question: request, answer: explanation }]);
  fireEvent.click(screen.getByRole('tab', { name: '我的笔记' }));
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect((screen.getByRole('textbox', { name: '我的笔记' }) as HTMLTextAreaElement).value).toBe('我理解后的重点：状态驱动界面。');
});

it('首页开始研读直接得到讲解，不出现中间确认或草稿步骤', async () => {
  render(<App />);
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: request } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '开始研读' })); });
  expect(streamStudyChat).toHaveBeenCalledOnce();
  expect(screen.getByRole('heading', { name: '核心原理' })).toBeDefined();
  expect(screen.queryByText('最近一次确认输入')).toBeNull();
});

it('失败直接显示错误并可重试，不生成个人笔记或切换标签', async () => {
  vi.mocked(streamStudyChat).mockRejectedValueOnce(new Error('模型服务不可用'));
  openAndWrite(); await send();
  expect(screen.getByRole('alert').textContent).toBe('模型服务不可用');
  expect(screen.getByRole('tab', { name: 'AI 助手' }).getAttribute('aria-selected')).toBe('true');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试这条回答' })); });
  expect(streamStudyChat).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('heading', { name: '核心原理' })).toBeDefined();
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
