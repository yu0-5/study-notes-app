import type { DocumentImporter, StudyDocument } from '../types/document';
import type { StudyChat } from '../hooks/useStudyChat';
import { useChatScroll } from '../hooks/useChatScroll';
import { useChatWindow } from '../hooks/useChatWindow';
import { StudyChatMessage } from './StudyChatMessage';
import { AssistantWelcome } from './AssistantWelcome';
import { LearningRequestComposer } from './LearningRequestComposer';

type AiAssistantPanelProps = {
  document: StudyDocument | undefined;
  disabled: boolean;
  active?: boolean;
  chat: StudyChat;
  onImport: DocumentImporter;
};

export function AiAssistantPanel({ document, disabled, chat, onImport, active = true }: AiAssistantPanelProps) {
  const documentId = document?.id ?? '';
  const { visibleMessages, start, expanded, showEarlier, collapse } = useChatWindow(documentId, chat.messages);
  const { viewportRef, contentRef, onScroll, showLatest, scrollToLatest, prepareForPrepend } =
    useChatScroll(documentId, chat.messages, active, start);
  return (
    <section className="ai-assistant-panel" aria-label="AI 学习助手">
      <div className="chat-context-hint">{document ? `正在研读：${document.title}` : '请先上传学习资料'}</div>
      <div className="chat-messages" aria-label="对话记录" tabIndex={0}
        ref={viewportRef} onScroll={onScroll}>
        <div className="chat-messages-content" ref={contentRef}>
          {(start > 0 || expanded) && <div className="chat-history-controls">
            {start > 0 && <button type="button" onClick={() => { prepareForPrepend(); showEarlier(); }}>
              查看更早对话（{start} 条）
            </button>}
            {expanded && <button type="button" onClick={() => { scrollToLatest(); collapse(); }}>收起较早对话</button>}
          </div>}
          {chat.messages.length === 0 ? <AssistantWelcome /> : visibleMessages.map((message) => (
            <StudyChatMessage key={message.id} message={message}>
              {message.id === chat.retryableMessageId && (
                <button className="assistant-retry" type="button" disabled={disabled || chat.isReplying}
                  onClick={() => { scrollToLatest(); void chat.retryLastReply(); }}>重试这条回答</button>
              )}
            </StudyChatMessage>
          ))}
        </div>
      </div>
      <div className="assistant-compose-dock">
        {showLatest && <button type="button" className="assistant-latest"
          onClick={scrollToLatest}>回到最新 ↓</button>}
        {chat.isReplying && <div className="assistant-reply-status">
          <span role="status">正在处理《{chat.replyingTo}》的提问…</span>
          <button type="button" onClick={chat.stop}>停止回答</button>
        </div>}
        <LearningRequestComposer key={document?.id ?? 'no-document'} value={chat.draft} onChange={chat.changeDraft}
          disabled={disabled} inputDisabled={!document} onImport={onImport} onSubmit={() => { void chat.send(); }}
          submitDisabled={!document || chat.isReplying || Boolean(chat.sourceError) || !chat.draft.trim()}
          actionLabel="发送" attachmentTitle={document?.title} />
        {chat.sourceError && <p role="alert" className="input-error">{chat.sourceError}</p>}
      </div>
    </section>
  );
}
