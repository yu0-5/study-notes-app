import { memo, type ReactNode } from 'react';
import type { ChatMessage } from '../types/chat';
import { MarkdownPreview } from './MarkdownPreview';

// 历史消息对象未变化时跳过整条渲染；活动回答仍随正文更新。
export const StudyChatMessage = memo(function StudyChatMessage({
  message,
  children,
}: { message: ChatMessage; children?: ReactNode }) {
  return (
    <article data-message-id={message.id} className={message.role === 'user' ? 'chat-question' : 'chat-answer'}>
      <strong>
        {message.role === 'user' ? '你' : 'AI 助手'}
      </strong>
      {message.role === 'user' ? <>
        <p>{message.content}</p>
        {message.contextTruncated && <p className="chat-context-notice">历史回答较长，本次使用首尾摘录作为上下文。</p>}
      </> : (
        <>
          {message.content ? <div data-note-selectable><MarkdownPreview content={message.content} /></div> : message.status !== 'waiting' && <p>尚未收到正文。</p>}
          {message.status === 'waiting' && <p role="status">正在等待 AI 响应……</p>}
          {message.status === 'streaming' && (
            <p role="status">正在接收回答……</p>
          )}
          {message.status === 'stopped' && <p>已停止，以上为未完成片段。</p>}
          {message.status === 'completed' && (
            <p>{`回答已完成，模型：${message.model}`}</p>
          )}
          {message.status === 'error' && <p role="alert">{message.error}</p>}
          {children}
        </>
      )}
    </article>
  );
});
