/// <reference types="node" />
import { webcrypto } from 'node:crypto';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useQuiz } from '../hooks/useQuiz';
import { requestQuiz } from '../services/quizApi';
import { QuizPanel } from './QuizPanel';

vi.mock('../services/quizApi', () => ({ requestQuiz: vi.fn() }));

const source = { id: 'doc', title: '网络', format: 'text' as const, content: 'TCP 提供可靠传输。' };
const stem = '什么协议提供可靠传输？';
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const focus = () => screen.getByLabelText('考查重点（可选）');

function Classroom({ goal = '可靠传输', id = source.id }: { goal?: string; id?: string }) {
  const quiz = useQuiz(id, vi.fn());
  return <>
    <button onClick={() => quiz.preparePractice(goal)}>再练几题</button>
    <QuizPanel quiz={quiz} source={{ ...source, id }} onRange={vi.fn()} onPage={vi.fn()} disabled={false}
      modelBusy={false} mistakes={[]} dirty={false} saveMessage="" onSave={async () => true} onForget={vi.fn()} />
  </>;
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.mocked(requestQuiz).mockImplementation(async ({ document }) => ({
    id: crypto.randomUUID(), documentId: document.id, contentHash: document.contentHash,
    questions: [{ stem, options: ['TCP', 'UDP', 'IP', 'ARP'] }],
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('课后练习离开错题本，预填本课重点且不自动出题，手动修改按资料隔离', async () => {
  const view = render(<Classroom />);
  click('错题本 · 0');
  click('再练几题');
  expect(focus()).toHaveProperty('value', '可靠传输');
  fireEvent.change(focus(), { target: { value: '丢包重传' } });
  view.rerender(<Classroom id="other" />);
  expect(focus()).toHaveProperty('value', '');
  view.rerender(<Classroom />);
  expect(focus()).toHaveProperty('value', '丢包重传');
  expect(requestQuiz).not.toHaveBeenCalled();
  click('生成练习');
  await screen.findByText(stem);
  expect(vi.mocked(requestQuiz).mock.calls[0][0].focus).toBe('丢包重传');
});

it('正在作答时保留本组进度，只在确认切换后带入新重点，截断时保留完整字符', async () => {
  render(<Classroom goal={'题'.repeat(159) + '🔢'} />);
  click('生成练习');
  await screen.findByText(stem);
  const choice = screen.getAllByRole('radio')[1];
  fireEvent.click(choice);
  click('再练几题');
  expect(screen.getByText(/已保留本组练习/)).toBeDefined();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  click('改练课堂内容');
  expect(choice).toHaveProperty('checked', true);
  click('改练课堂内容');
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(focus()).toHaveProperty('value', '题'.repeat(159));
  expect(requestQuiz).toHaveBeenCalledTimes(1);
});
