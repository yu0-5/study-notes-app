import { useEffect, useState } from 'react';

type Result = { ok: boolean; message: string };
type Selection = { text: string; x: number; y: number; targetId?: string };
export function SelectionNoteAction({ enabled, onAppend, onOpenNotes }: {
  enabled: boolean;
  onAppend: (text: string, targetId?: string) => Result;
  onOpenNotes: (targetId?: string) => void;
}) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [feedback, setFeedback] = useState<(Result & { targetId?: string }) | null>(null);
  useEffect(() => {
    if (!enabled) return;
    function readSelection() {
      const selected = window.getSelection();
      if (!selected || selected.isCollapsed || !selected.rangeCount) { setSelection(null); return; }
      const range = selected.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const element = node instanceof Element ? node : node.parentElement;
      const source = element?.closest('[data-note-selectable]');
      const text = selected.toString().trim();
      if (!source?.isConnected || source.getAttribute('data-note-selectable') === 'false' || source.closest('[hidden]') || !text || !source.contains(range.startContainer) || !source.contains(range.endContainer)) {
        setSelection(null); return;
      }
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) { setSelection(null); return; }
      setSelection({ text, targetId: source.getAttribute('data-note-target') ?? undefined,
        x: Math.max(8, Math.min(rect.left, window.innerWidth - 132)),
        y: Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 48)) });
    }
    document.addEventListener('pointerup', readSelection);
    document.addEventListener('keyup', readSelection);
    document.addEventListener('selectionchange', readSelection);
    window.addEventListener('scroll', readSelection, true);
    window.addEventListener('resize', readSelection);
    return () => {
      document.removeEventListener('pointerup', readSelection);
      document.removeEventListener('keyup', readSelection);
      document.removeEventListener('selectionchange', readSelection);
      window.removeEventListener('scroll', readSelection, true);
      window.removeEventListener('resize', readSelection);
    };
  }, [enabled]);
  return <>
    {enabled && selection && <div className="selection-note-actions" style={{ left: selection.x, top: selection.y }}>
      <button className="selection-note-action" type="button" onPointerDown={event => event.preventDefault()}
        onClick={() => {
          const result = onAppend(selection.text, selection.targetId); setFeedback({ ...result, targetId: selection.targetId });
          if (result.ok) { window.getSelection()?.removeAllRanges(); setSelection(null); }
        }}>＋ 加入笔记</button>
    </div>}
    {enabled && feedback && <div className="note-excerpt-feedback" role={feedback.ok ? 'status' : 'alert'}>
      <span>{feedback.message}</span>
      {feedback.ok && <button type="button" onClick={() => { onOpenNotes(feedback.targetId); setFeedback(null); }}>查看笔记</button>}
      <button type="button" aria-label="关闭摘录提示" onClick={() => setFeedback(null)}>×</button>
    </div>}
  </>;
}
