import { useEffect, useMemo, useRef, useState } from 'react';
import type { StudyDocument } from '../types/document';
import type { ChatMessage } from '../types/chat';
import { streamStudyChat } from '../services/studyChatApi';
import { createChatInput } from '../utils/studyChatInput';
import { createStreamTextBuffer, type StreamTextBuffer } from '../utils/streamTextBuffer';
import { CHAT_SOURCE_LIMIT, CHAT_QUESTION_LIMIT, type StudyChatInput } from '../../shared/chat';

type ActiveReply = {
  documentId: string;
  controller: AbortController;
  buffer: StreamTextBuffer;
};

export function useStudyChat(
  document: StudyDocument | undefined,
  disabled: boolean,
) {
  const [draftsByDocument, setDraftsByDocument] =
    useState<Record<string, string>>({});

  const [messagesByDocument, setMessagesByDocument] =
    useState<Record<string, ChatMessage[]>>({});

  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const activeReplyRef = useRef<ActiveReply | null>(null);

  const documentId = document?.id ?? '';
  const draft = draftsByDocument[documentId] ?? '';
  const messages = messagesByDocument[documentId] ?? [];
  const isReplying = replyingTo !== null;
  const lastMessage = messages.at(-1);
  const sourceCount = useMemo(() =>
    Array.from(document?.content.replace(/\r\n?/g, '\n') ?? '').length,
  [document?.content]);
  const sourceError = !document ? ''
    : !document.content.trim() ? '当前资料没有可供问答的正文'
    : sourceCount > CHAT_SOURCE_LIMIT ? `当前文件超过 ${CHAT_SOURCE_LIMIT} 个字符，请精简文件后再研读` : '';

  const retryableMessageId =
    lastMessage?.role === 'assistant' &&
    (lastMessage.status === 'stopped' || lastMessage.status === 'error')
      ? lastMessage.id
      : null;

  useEffect(() => {
    return () => {
      const activeReply = activeReplyRef.current;
      activeReplyRef.current = null;
      activeReply?.buffer.cancel();
      activeReply?.controller.abort();
    };
  }, []);

  function changeDraft(content: string, targetId = document?.id) {
    if (!targetId) {
      return;
    }

    setDraftsByDocument((previous) => ({
      ...previous,
      [targetId]: content,
    }));
  }

  function updateMessage(
    sourceId: string,
    messageId: string,
    update: (message: ChatMessage) => ChatMessage,
  ) {
    setMessagesByDocument((previous) => {
      const sourceMessages = previous[sourceId];

      // 已删除的会话不能被迟到的回调重新创建。
      if (!sourceMessages?.some((message) => message.id === messageId)) {
        return previous;
      }

      return {
        ...previous,
        [sourceId]: sourceMessages.map((message) =>
          message.id === messageId ? update(message) : message,
        ),
      };
    });
  }

  async function runReply(
    sourceId: string,
    sourceTitle: string,
    answerId: string,
    input: StudyChatInput,
  ) {
    const controller = new AbortController();
    const buffer = createStreamTextBuffer((text) => {
      if (activeReplyRef.current !== activeReply) return;
      updateMessage(sourceId, answerId, (message) => ({
        ...message,
        content: message.content + text,
        status: 'streaming',
      }));
    });
    const activeReply: ActiveReply = { documentId: sourceId, controller, buffer };
    activeReplyRef.current = activeReply;
    setReplyingTo(sourceTitle);

    try {
      const onDelta = (text: string) => {
        if (controller.signal.aborted || activeReplyRef.current !== activeReply) return;

        buffer.push(text);
      };
      const result = await streamStudyChat(input, controller.signal, onDelta);
      const model = result.model;

      controller.signal.throwIfAborted();

      if (activeReplyRef.current !== activeReply) {
        return;
      }

      buffer.finish();
      updateMessage(sourceId, answerId, (message) => ({
        ...message,
        status: 'completed',
        model,
        input: undefined,
      }));
    } catch (error) {
      if (activeReplyRef.current !== activeReply) {
        return;
      }

      buffer.finish();
      updateMessage(sourceId, answerId, (message) => ({
        ...message,
        status: controller.signal.aborted ? 'stopped' : 'error',
        error: controller.signal.aborted
          ? undefined
          : error instanceof Error
            ? error.message
            : '回答失败，请重试',
      }));
    } finally {
      buffer.cancel();
      if (activeReplyRef.current === activeReply) {
        activeReplyRef.current = null;
        setReplyingTo(null);
      }
    }
  }

  async function send(request = draft) {
    if (
      !document ||
      disabled ||
      sourceError ||
      activeReplyRef.current ||
      request.trim() === '' ||
      Array.from(request.trim()).length > CHAT_QUESTION_LIMIT
    ) {
      return;
    }

    // 固定本次操作的来源，后续不再读取当前选中的资料。
    const sourceId = document.id;
    const sourceTitle = document.title || '未命名资料';
    const question = request.trim();
    const answerId = crypto.randomUUID();
    const input = createChatInput(document, question, messages);

    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: question,
      status: 'completed',
      mode: 'ai',
      contextTruncated: input.history.some((turn) => turn.truncated),
    };

    const assistantMessage: ChatMessage = {
      id: answerId,
      role: 'assistant',
      content: '',
      status: 'waiting',
      mode: 'ai',
      input,
    };

    setMessagesByDocument((previous) => {
      const sourceMessages = previous[sourceId] ?? [];
      // 旧回答在发送下一问后不再可重试，释放它保留的完整原文和历史快照。
      const previousAnswer = sourceMessages.at(-1);
      const history = previousAnswer?.input
        ? [...sourceMessages.slice(0, -1), { ...previousAnswer, input: undefined }]
        : sourceMessages;
      return { ...previous, [sourceId]: [...history, userMessage, assistantMessage] };
    });

    setDraftsByDocument((previous) => ({
      ...previous,
      [sourceId]: '',
    }));

    await runReply(sourceId, sourceTitle, answerId, input);
  }

  async function retryLastReply() {
    if (
      !document ||
      disabled ||
      activeReplyRef.current ||
      !retryableMessageId
    ) {
      return;
    }

    const questionMessage = messages.at(-2);

    if (questionMessage?.role !== 'user') {
      return;
    }

    const sourceId = document.id;
    const sourceTitle = document.title || '未命名资料';
    const answerId = retryableMessageId;
    const previousAnswer = messages.at(-1)!;
    // 重试复用原问题、原文和历史快照，但使用新的传输请求 ID。
    const input = previousAnswer.input
      ? { ...previousAnswer.input, requestId: crypto.randomUUID() }
      : createChatInput(document, questionMessage.content, messages.slice(0, -2));

    updateMessage(sourceId, answerId, (message) => ({
      ...message,
      content: '',
      status: 'waiting',
      error: undefined,
      input,
    }));

    await runReply(
      sourceId,
      sourceTitle,
      answerId,
      input,
    );
  }

  function stop() {
    const activeReply = activeReplyRef.current;
    activeReply?.buffer.finish();
    activeReply?.controller.abort();
  }

  function clearDocument(id: string) {
    const activeReply = activeReplyRef.current;

    if (activeReply?.documentId === id) {
      // 先使旧任务失效，再取消，避免它的 catch/finally 干扰新任务。
      activeReplyRef.current = null;
      activeReply.buffer.cancel();
      activeReply.controller.abort();
      setReplyingTo(null);
    }

    setDraftsByDocument((previous) => {
      if (!(id in previous)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });

    setMessagesByDocument((previous) => {
      if (!(id in previous)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  return {
    mode: 'ai' as const,
    sourceCount,
    sourceError,
    draft,
    messages,
    isReplying,
    replyingTo,
    retryableMessageId,
    changeDraft,
    send,
    stop,
    retryLastReply,
    clearDocument,
  };
}

export type StudyChat = ReturnType<typeof useStudyChat>;
