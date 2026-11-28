import { useMemo, useState } from 'react';
import { CHAT_VISIBLE_MESSAGES } from '../../shared/chat';
import type { ChatMessage } from '../types/chat';

export function useChatWindow(documentId: string, messages: ChatMessage[]) {
  const [starts, setStarts] = useState<Record<string, number | undefined>>({});
  const latestStart = Math.max(0, messages.length - CHAT_VISIBLE_MESSAGES);
  // 展开后固定起点，后续流输出不会把用户正在阅读的较早消息移出窗口。
  const start = Math.min(starts[documentId] ?? latestStart, latestStart);
  const visibleMessages = useMemo(() => messages.slice(start), [messages, start]);

  function showEarlier() {
    setStarts((previous) => ({ ...previous, [documentId]: Math.max(0, start - CHAT_VISIBLE_MESSAGES) }));
  }
  function collapse() {
    setStarts((previous) => ({ ...previous, [documentId]: undefined }));
  }
  return { visibleMessages, start, expanded: starts[documentId] !== undefined, showEarlier, collapse };
}
