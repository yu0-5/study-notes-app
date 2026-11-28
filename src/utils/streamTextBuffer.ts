const DEFAULT_FLUSH_INTERVAL_MS = 32;

// 接收片段不等待 UI；在固定时间窗合并更新，结束时同步提交剩余正文。
export function createStreamTextBuffer(
  onFlush: (text: string) => void,
  intervalMs = DEFAULT_FLUSH_INTERVAL_MS,
) {
  let chunks: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  function clearTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function flush() {
    clearTimer();
    if (chunks.length === 0) return;
    const text = chunks.join('');
    chunks = [];
    onFlush(text);
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'hidden') flush();
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  function close() {
    closed = true;
    clearTimer();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  }

  return {
    push(text: string) {
      if (closed || text === '') return;
      chunks.push(text);
      if (timer === undefined) timer = setTimeout(flush, intervalMs);
    },
    finish() {
      if (closed) return;
      try { flush(); } finally { close(); }
    },
    cancel() {
      chunks = [];
      close();
    },
  };
}

export type StreamTextBuffer = ReturnType<typeof createStreamTextBuffer>;
