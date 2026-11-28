import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { StudyChatMessage } from './StudyChatMessage';
import type { ChatMessage } from '../types/chat';

afterEach(cleanup);
it('区分等待响应、接收正文和停止，不把请求等待显示为已有正文', () => {
  const message: ChatMessage = { id: 'a', role: 'assistant', content: '', status: 'waiting', mode: 'ai' };
  const view = render(<StudyChatMessage message={message} />);
  expect(screen.getByRole('status').textContent).toBe('正在等待 AI 响应……');
  expect(screen.queryByText('尚未收到正文。')).toBeNull();
  view.rerender(<StudyChatMessage message={{ ...message, content: '正文', status: 'streaming' }} />);
  expect(screen.getByRole('status').textContent).toBe('正在接收回答……');
  view.rerender(<StudyChatMessage message={{ ...message, status: 'stopped' }} />);
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByText('已停止，以上为未完成片段。')).toBeDefined();
});
it('上下文使用摘录时向用户说明，原用户问题不被改写', () => {
  render(<StudyChatMessage message={{ id: 'u', role: 'user', content: '继续解释', status: 'completed', contextTruncated: true }} />);
  expect(screen.getByText('继续解释', { exact: true })).toBeDefined();
  expect(screen.getByText('历史回答较长，本次使用首尾摘录作为上下文。')).toBeDefined();
});
