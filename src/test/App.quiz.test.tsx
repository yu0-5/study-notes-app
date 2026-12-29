/// <reference types="node" />
import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App';
import { loadWorkspace } from '../services/workspaceStorage';
import { type QuizRequest } from '../../shared/quiz';

const storage = 'study-workspace-v1';
const docs = ['网络', '操作系统'].map((title, i) => ({ id: 'd' + i, title, content: '可靠传输', format: 'text' }));
const question = { stem: '哪项保证可靠传输？', options: ['TCP', 'IP', 'UDP', 'ARP'] };
const id = '99165754-4612-4780-9267-5b317086e13b';
const button = (name: string) => screen.getByRole('button', { name });
const practice = () => fireEvent.click(button('课后练习'));
let source: QuizRequest['document'];
let tamper: boolean;

beforeEach(() => {
  localStorage.setItem(storage, JSON.stringify({ documents: docs, notes: { d0: '我的笔记' } }));
  vi.stubGlobal('crypto', webcrypto);
  tamper = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    if (url.endsWith('/grade')) {
      const evidence = { documentId: source.id, contentHash: source.contentHash, evidenceId: 'one',
        title: source.title, start: 0, end: 4, lineStart: 1, lineEnd: 1, text: '可靠传输', chunkId: 'one' };
      return Response.json({ id, correct: tamper ? 1 : 0, questions: [
        { ...question, evidence, explanation: '使用确认机制', answer: 'A', quote: '可靠传输' },
      ] });
    }
    source = JSON.parse(options.body as string).document;
    return Response.json({ id, contentHash: source.contentHash, documentId: source.id, questions: [question] });
  }));
});
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); });

async function start() {
  render(<App />);
  fireEvent.click(button('网络')); practice();
  fireEvent.click(await screen.findByRole('button', { name: '生成练习' }));
  await screen.findByText(question.stem);
  expect(screen.queryByText('使用确认机制')).toBeNull();
  expect(button('交卷判分')).toHaveProperty('disabled', true);
  fireEvent.click(screen.getAllByRole('radio')[1]);
}

it('切换资料保留作答，错题按资料隔离并可保存、重做、移除', async () => {
  await start();
  fireEvent.click(button('资料')); fireEvent.click(button('操作系统'));
  expect(screen.queryByText(question.stem)).toBeNull();
  fireEvent.click(button('网络'));
  expect(screen.getAllByRole('radio')[1]).toHaveProperty('checked', true);
  fireEvent.click(button('交卷判分'));
  await screen.findByText('0 分');
  expect(screen.queryByRole('button', { name: '制成闪卡' })).toBeNull();
  expect(loadWorkspace().mistakes).toBeUndefined();
  fireEvent.click(button('保存错题及工作台'));
  await screen.findByText('资料、笔记与错题已保存到当前浏览器');
  expect(loadWorkspace().mistakes?.[0].picked).toBe('B');
  fireEvent.click(button('操作系统')); expect(button('错题本 · 0')).toBeDefined();
  fireEvent.click(button('网络')); fireEvent.click(button('错题本 · 1'));
  fireEvent.click(screen.getAllByRole('radio')[0]); fireEvent.click(button('核对答案'));
  expect(screen.getByText('回答正确')).toBeDefined();
  expect(screen.queryByRole('button', { name: '制成闪卡' })).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
  fireEvent.click(button('移出错题本')); fireEvent.click(button('保存错题及工作台'));
  await waitFor(() => expect(loadWorkspace().mistakes).toBeUndefined());
  expect(loadWorkspace().notes.d0).toBe('我的笔记');
});

it('异常得分不会进入错题本，重复提交原作答可恢复', async () => {
  await start();
  tamper = true;
  fireEvent.click(button('交卷判分'));
  await screen.findByText(/判分结果异常/);
  expect(button('错题本 · 0')).toBeDefined();
  tamper = false;
  fireEvent.click(button('重试交卷'));
  await screen.findByText('0 分');
  expect(button('错题本 · 1')).toBeDefined();
});

it('停止后不采纳迟到的试卷', async () => {
  let resolve!: (value: Response) => void;
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }));
  render(<App />);
  fireEvent.click(button('网络')); practice();
  fireEvent.click(await screen.findByRole('button', { name: '生成练习' }));
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  const { document } = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  fireEvent.click(button('停止出题'));
  await act(async () => { resolve(Response.json({ id, documentId: document.id, contentHash: document.contentHash, questions: [question] })); });
  expect(screen.queryByText(question.stem)).toBeNull();
  expect(button('生成练习')).toBeDefined();
});

it('错误的题目存档不会阻断资料或笔记读取', () => {
  localStorage.setItem(storage, JSON.stringify({ documents: docs, notes: { d0: '旧笔记' }, mistakes: [false] }));
  const result = loadWorkspace();
  expect(result.mistakeWarning).toBeTruthy();
  expect(result.error).toBe('');
  expect(result.notes.d0).toBe('旧笔记');
});
