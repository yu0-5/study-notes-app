import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AiAssistantPanel } from './AiAssistantPanel';
import type { StudyChat } from '../hooks/useStudyChat';
import type { ChatMessage } from '../types/chat';

afterEach(cleanup);
const document = { id: 'a', title: '资料', content: '正文', projectId: 'p', format: 'text' as const };
function messages(turns: number): ChatMessage[] {
  return Array.from({ length: turns }, (_, index) => [
    { id: `u${index}`, role: 'user' as const, content: `问题${index}`, status: 'completed' as const, mode: 'ai' as const },
    { id: `a${index}`, role: 'assistant' as const, content: `回答${index}`, status: 'completed' as const, mode: 'ai' as const, model: 'm' },
  ]).flat();
}
function chat(messageList: ChatMessage[]): StudyChat {
  return { mode: 'ai', sourceCount: 2, sourceError: '', draft: '', messages: messageList,
    isReplying: false, replyingTo: null, retryableMessageId: null, changeDraft: vi.fn(),
    send: vi.fn().mockResolvedValue(undefined), stop: vi.fn(), retryLastReply: vi.fn().mockResolvedValue(undefined), clearDocument: vi.fn() };
}
const importer = async () => ({ ok: true as const, document });

it('长会话默认只渲染最近 20 条，早期对话可展开再收起，原消息不丢失', () => {
  const messageList = messages(100);
  const view = render(<AiAssistantPanel document={document} disabled={false} chat={chat(messageList)} onImport={importer} />);
  expect(view.container.querySelectorAll('[data-message-id]')).toHaveLength(20);
  expect(screen.queryByText('问题0', { exact: true })).toBeNull();
  expect(screen.getByText('问题99', { exact: true })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '查看更早对话（180 条）' }));
  expect(view.container.querySelectorAll('[data-message-id]')).toHaveLength(40);
  expect(screen.getByText('问题80', { exact: true })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '收起较早对话' }));
  expect(view.container.querySelectorAll('[data-message-id]')).toHaveLength(20);
  expect(messageList).toHaveLength(200);
});

it('展开的阅读起点不会因新消息被挤走，文件之间保留各自的展开范围', () => {
  const messageList = messages(12);
  const view = render(<AiAssistantPanel document={document} disabled={false} chat={chat(messageList)} onImport={importer} />);
  fireEvent.click(screen.getByRole('button', { name: '查看更早对话（4 条）' }));
  view.rerender(<AiAssistantPanel document={document} disabled={false} chat={chat(messages(13))} onImport={importer} />);
  expect(screen.getByText('问题0', { exact: true })).toBeDefined();
  view.rerender(<AiAssistantPanel document={{ ...document, id: 'b' }} disabled={false} chat={chat(messageList)} onImport={importer} />);
  expect(view.container.querySelectorAll('[data-message-id]')).toHaveLength(20);
  view.rerender(<AiAssistantPanel document={document} disabled={false} chat={chat(messages(13))} onImport={importer} />);
  expect(screen.getByText('问题0', { exact: true })).toBeDefined();
});
