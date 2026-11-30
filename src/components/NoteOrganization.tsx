import { useEffect, useRef, useState, type ReactNode } from 'react';
import { streamStudyChat } from '../services/studyChatApi';
import { createStreamTextBuffer } from '../utils/streamTextBuffer';
import { MarkdownPreview } from './MarkdownPreview';

export function NoteOrganization({ documentId, title, note, disabled, showOrganize = true, onChange, onResultReady, onPendingChange, children }: {
  documentId: string; title: string; note: string; disabled: boolean; onChange: (content: string) => void;
  showOrganize?: boolean;
  onPendingChange?: (pending: boolean) => void;
  onResultReady?: () => void;
  children?: (view: { controls: ReactNode; result: ReactNode; hasResult: boolean }) => ReactNode;
}) {
  const taskRef = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [partial, setPartial] = useState('');
  const [error, setError] = useState('');
  const [candidate, setCandidate] = useState<{ original: string; content: string } | null>(null);
  const [undo, setUndo] = useState<{ original: string; applied: string } | null>(null);
  useEffect(() => { onPendingChange?.(pending); return () => onPendingChange?.(false); }, [pending, onPendingChange]);
  useEffect(() => () => { const task = taskRef.current; taskRef.current = null; task?.abort(); }, []);
  useEffect(() => {
    if (candidate?.original === note && resultRef.current?.getClientRects().length) {
      resultRef.current.scrollIntoView({ block: 'start' });
    }
  }, [candidate, note]);

  async function organize() {
    if (disabled || taskRef.current || !note.trim()) return;
    if (Array.from(note).length > 20000) { setError('笔记超过 20000 个字符，请精简后整理'); return; }
    const original = note;
    const controller = new AbortController(); taskRef.current = controller;
    setPending(true); setError(''); setCandidate(null); setPartial(''); setUndo(null);
    const buffer = createStreamTextBuffer((text) => {
      if (taskRef.current === controller) setPartial((previous) => previous + text);
    });
    try {
      const result = await streamStudyChat({ requestId: crypto.randomUUID(), documentId,
        documentTitle: title, sourceText: original, question: '仅调整已有笔记的逻辑顺序和 Markdown 格式，保留原意与细节，不扩写。', history: [] },
      controller.signal, (text) => { if (!controller.signal.aborted && taskRef.current === controller) buffer.push(text); }, '/api/notes/organize/stream');
      controller.signal.throwIfAborted();
      if (taskRef.current !== controller) return;
      buffer.finish(); setCandidate({ original, content: result.content }); onResultReady?.();
    } catch (failure) {
      if (taskRef.current === controller) {
        buffer.finish(); setError(controller.signal.aborted ? '已停止整理，原笔记保留不变' : failure instanceof Error ? failure.message : '整理失败，请重试');
      }
    } finally {
      buffer.cancel();
      if (taskRef.current === controller) { taskRef.current = null; setPending(false); }
    }
  }
  const stale = candidate !== null && candidate.original !== note;
  const controls = (showOrganize || pending || error || undo) ? <section className="note-organization" aria-label="笔记整理操作">
    {(showOrganize || pending) && <div className="note-organization-heading">
      {showOrganize && <button type="button" disabled={disabled || pending || !note.trim()} onClick={() => { void organize(); }}>AI 整理</button>}
      {pending && <button type="button" onClick={() => taskRef.current?.abort()}>停止整理</button>}
    </div>}
    {pending && <p role="status">正在整理笔记，原文保留不变…</p>}
    {error && <p role="alert">{error}</p>}
    {undo && <div><button type="button" disabled={disabled || note !== undo.applied}
      onClick={() => { if (!disabled && note === undo.applied) { onChange(undo.original); setUndo(null); } }}>撤销本次整理</button></div>}
  </section> : null;
  const result = <>
    {pending && partial && <div className="organized-preview"><MarkdownPreview content={partial} /></div>}
    {candidate && <div className="organized-preview" ref={resultRef}>
      <h3>整理结果</h3>
      <MarkdownPreview content={candidate.content} />
      {stale && <p role="alert">笔记已更新，请重新整理，避免覆盖新内容。</p>}
      <button type="button" disabled={disabled || stale} onClick={() => {
        if (disabled || candidate.original !== note) return;
        onChange(candidate.content); setUndo({ original: candidate.original, applied: candidate.content }); setCandidate(null); setPartial('');
      }}>确认替换笔记</button>
      <button type="button" onClick={() => { setCandidate(null); setPartial(''); }}>放弃整理结果</button>
    </div>}
  </>;
  return children ? children({ controls, result, hasResult: Boolean(candidate || (pending && partial)) })
    : <>{controls}{result}</>;
}
