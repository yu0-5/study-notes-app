import { DOCUMENT_ACCEPT } from '../utils/textFile';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { LEARNING_REQUEST_LIMIT } from '../../shared/generation';
import type { DocumentImporter } from '../types/document';

const suggestions = [
  ['面试准备', '我想准备前端面试，请整理核心原理、常见追问，并给出参考回答。'],
  ['梳理重点', '请梳理这份资料的知识结构，标出重点和容易混淆的地方。'],
  ['从零理解', '我刚开始学习，请用通俗的语言和具体例子，循序渐进地讲解。'],
] as const;

type Props = {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  inputDisabled?: boolean;
  onImport: DocumentImporter;
  onSubmit: () => void;
  submitDisabled?: boolean;
  actionLabel: string;
  attachmentTitle?: string;
  home?: boolean;
  compact?: boolean;
  showSuggestions?: boolean;
};

export function LearningRequestComposer({
  value, onChange, disabled, onImport, onSubmit, submitDisabled = false,
  actionLabel, attachmentTitle, home = false, inputDisabled = false,
  compact = false, showSuggestions = true,
}: Props) {
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const importPendingRef = useRef(false);
  const mountedRef = useRef(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState('');
  useLayoutEffect(() => {
    if (!compact) return;
    const resize = () => {
      const editor = editorRef.current;
      // 隐藏的笔记/首页面板没有可测量高度，保留上次尺寸。
      if (!editor || !editor.clientWidth) return;
      const style = getComputedStyle(editor);
      const minimum = parseFloat(style.minHeight) || 44;
      const maximum = parseFloat(style.maxHeight) || 120;
      editor.style.height = '0px';
      editor.style.height = `${Math.max(minimum, Math.min(editor.scrollHeight, maximum))}px`;
    };
    resize();
    let lastWidth = editorRef.current?.clientWidth;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      const width = editorRef.current?.clientWidth;
      // 只响应宽度变化，避免设置高度再次触发观察回调的循环。
      if (width === lastWidth) return;
      lastWidth = width;
      resize();
    });
    if (editorRef.current) observer?.observe(editorRef.current);
    window.addEventListener('resize', resize);
    return () => { observer?.disconnect(); window.removeEventListener('resize', resize); };
  }, [compact, value]);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const count = Array.from(value.trim()).length;
  const tooLong = count > LEARNING_REQUEST_LIMIT;
  const controlsDisabled = disabled || isImporting;
  const canSubmit = !controlsDisabled && !inputDisabled && !submitDisabled && count > 0 && !tooLong;

  async function handleImport(file: File) {
    // ref 在本次事件内立即加锁，不依赖下一次渲染才阻止重复选择。
    if (disabled || importPendingRef.current) return;
    importPendingRef.current = true;
    setIsImporting(true);
    setImportError('');
    try {
      const result = await onImport(file);
      if (mountedRef.current && !result.ok) setImportError(result.message);
    } catch (error) {
      if (mountedRef.current) setImportError(error instanceof Error ? error.message : '导入失败，请重试');
    } finally {
      importPendingRef.current = false;
      if (mountedRef.current) setIsImporting(false);
    }
  }

  return (
    <div className={`request-entry${home ? ' request-entry--home' : ''}${compact ? ' request-entry--compact' : ''}`}>
      <form className="request-composer" onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit && !importPendingRef.current) onSubmit();
      }}>
        <label className="sr-only" htmlFor={id}>学习诉求</label>
        <textarea ref={editorRef} id={id} value={value} disabled={controlsDisabled || inputDisabled}
          placeholder={home
            ? '例如：我想准备前端面试，请结合例子讲清楚这份资料里的重点…'
            : '告诉我你想怎么学：从零讲解、结合例子解释，或继续追问…'}
          aria-describedby={tooLong || count > 0 ? `${id}-hint` : undefined} aria-invalid={tooLong}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="request-toolbar">
          <div className="request-attachments">
            <input ref={fileRef} type="file" accept={DOCUMENT_ACCEPT} hidden disabled={controlsDisabled}
              aria-label="上传学习资料" onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void handleImport(file);
              }} />
            <button type="button" className="request-upload" aria-label="上传学习资料"
              title="上传 TXT、Markdown 或 PDF" disabled={controlsDisabled} onClick={() => fileRef.current?.click()}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            </button>
            {attachmentTitle && <span className="request-attachment" title={attachmentTitle}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H6v18h12V7zM14 3v5h5M9 12h6M9 16h6" /></svg>
              {attachmentTitle}
            </span>}
          </div>
          <button className={home ? 'request-submit request-submit--round' : 'request-submit'}
            type="submit" disabled={!canSubmit} aria-label={actionLabel} title={actionLabel}>
            {!home && <span>{actionLabel}</span>}
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6" /></svg>
          </button>
        </div>
      </form>
      {showSuggestions && <div className="request-suggestions" aria-label="学习诉求示例">
        {home && <span>快速开始</span>}
        {suggestions.map(([label, prompt]) => <button type="button" key={label} disabled={controlsDisabled || inputDisabled}
          onClick={() => onChange(value.includes(prompt) ? value : value.trim() ? `${value.trim()}\n${prompt}` : prompt)}>{label}</button>)}
      </div>}
      {(tooLong || count > 0) && <p id={`${id}-hint`} className="request-hint">
        {tooLong && `学习诉求不能超过 ${LEARNING_REQUEST_LIMIT} 个字符`}
        {count > 0 && <span className={tooLong ? 'request-count request-count--error' : 'request-count'}>{count} / {LEARNING_REQUEST_LIMIT}</span>}
      </p>}
      {isImporting && <p className="request-import-feedback" role="status">正在读取文件，请稍候…</p>}
      {importError && <p className="request-import-feedback input-error" role="alert">{importError}</p>}
    </div>
  );
}
