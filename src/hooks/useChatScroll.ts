import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { AgentRecord } from './useAgentRun';

type ScrollRecord = Pick<AgentRecord, 'id' | 'status'>;

const BOTTOM_THRESHOLD = 48;
type Position = { top: number; following: boolean; lastMessageId?: string; lastStatus?: ScrollRecord['status'] };

export function useChatScroll(documentId: string, messages: ScrollRecord[], active: boolean, windowStart = 0, revealCompleted = false) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const positionsRef = useRef(new Map<string, Position>());
  const prependAnchorRef = useRef<{ documentId: string; element: Element; top: number } | null>(null);
  const [showLatest, setShowLatest] = useState(false);

  const getPosition = useCallback(() => {
    let position = positionsRef.current.get(documentId);
    if (!position) {
      position = { top: 0, following: true };
      positionsRef.current.set(documentId, position);
    }
    return position;
  }, [documentId]);

  const syncScroll = useCallback(() => {
    const viewport = viewportRef.current;
    // 隐藏面板没有有效高度，不能用此时的几何信息覆盖阅读位置。
    if (!active || !viewport || viewport.clientHeight === 0) return;
    const position = getPosition();
    if (position.following) viewport.scrollTop = viewport.scrollHeight;
    position.top = viewport.scrollTop;
    setShowLatest(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > BOTTOM_THRESHOLD);
  }, [active, getPosition]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!active || !viewport || !content) return;
    const position = getPosition();
    viewport.scrollTop = position.following ? viewport.scrollHeight : position.top;
    syncScroll();
    // 窗口、输入框或正文高度改变时，同样尊重用户是否正在向上阅读。
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncScroll);
    observer?.observe(viewport);
    observer?.observe(content);
    return () => observer?.disconnect();
  }, [active, getPosition, syncScroll]);

  useLayoutEffect(() => {
    if (!active) return;
    const position = getPosition();
    const anchor = prependAnchorRef.current;
    const viewport = viewportRef.current;
    if (anchor && viewport && viewport.clientHeight > 0) {
      if (anchor.documentId === documentId && anchor.element.isConnected) {
        viewport.scrollTop += anchor.element.getBoundingClientRect().top - anchor.top;
        position.following = false;
      }
      prependAnchorRef.current = null;
    }
    const lastMessage = messages.at(-1);
    const lastMessageId = lastMessage?.id;
    // 用户发送了新一问，主动带到最新消息；同一回答的流式更新不重置阅读意图。
    if (lastMessageId !== position.lastMessageId) position.following = true;
    // Agent 报告整体出现时从正文开头读起；已向上阅读旧内容时不抢滚动。
    if (revealCompleted && viewport && viewport.clientHeight > 0 && position.following
      && lastMessageId === position.lastMessageId && position.lastStatus === 'running' && lastMessage?.status === 'completed') {
      const message = [...(contentRef.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [])]
        .find(element => element.dataset.messageId === lastMessageId);
      const start = message?.querySelector<HTMLElement>('[data-answer-start]');
      if (start) {
        position.following = false;
        viewport.scrollTop += start.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      }
    }
    position.lastMessageId = lastMessageId;
    position.lastStatus = lastMessage?.status;
    syncScroll();
  }, [active, documentId, getPosition, messages, syncScroll, windowStart, revealCompleted]);

  function onScroll() {
    const viewport = viewportRef.current;
    if (!active || !viewport || viewport.clientHeight === 0) return;
    const position = getPosition();
    position.top = viewport.scrollTop;
    position.following = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= BOTTOM_THRESHOLD;
    setShowLatest(!position.following);
  }

  function scrollToLatest() {
    getPosition().following = true;
    syncScroll();
  }

  function prepareForPrepend() {
    const element = contentRef.current?.querySelector('[data-message-id]');
    if (!element) return;
    getPosition().following = false;
    prependAnchorRef.current = { documentId, element, top: element.getBoundingClientRect().top };
  }

  function preserveReadingPosition() {
    const position = getPosition();
    position.following = false;
    position.top = viewportRef.current?.scrollTop ?? position.top;
  }

  return { viewportRef, contentRef, onScroll, showLatest, scrollToLatest, prepareForPrepend, preserveReadingPosition };
}
