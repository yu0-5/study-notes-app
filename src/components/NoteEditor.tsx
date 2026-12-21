import { useId, useState } from 'react';
import { MarkdownPreview} from './MarkdownPreview';
import type { NoteExportResult } from '../utils/noteExport';
import { NoteOrganization } from './NoteOrganization';

type NoteEditorProps = {
  documentId: string | null;
  documentTitle: string;
  note: string;
  loadError: string;
  editDisabled: boolean;
  saveDisabled: boolean;
  saveMessage: string;
  onNoteChange: (content: string) => void;
  onSave: () => void;
  onSource?: (params: URLSearchParams) => void;
  exportDisabledReason: string;
  onExport: () => NoteExportResult;
  organizeDisabled?: boolean;
  onOrganizingChange?: (pending: boolean) => void;
};

type ExportFeedback = {
  documentId: string;
  note: string;
  result: NoteExportResult;
};

export function NoteEditor({
  documentId,
  documentTitle,
  note,
  loadError,
  editDisabled,
  saveDisabled,
  saveMessage,
  onNoteChange,
  onSave,
  onSource,
  exportDisabledReason,
  onExport,
  organizeDisabled = false,
  onOrganizingChange,
}: NoteEditorProps) {
  const [isNotesPage, setIsNotesPage] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<ExportFeedback | null>(null);
  const exportHelpId = useId();
  const visibleExportResult =
    exportFeedback?.documentId === documentId && exportFeedback.note === note
      ? exportFeedback.result
      : null;

  function handleExport() {
    if (exportDisabledReason || !documentId) return;

    setExportFeedback({ documentId, note, result: onExport() });
  }
  return (
    <section className="workspace-column">
        <h2 className="column-title">我的笔记</h2>

        <div className="panel notes">
            <p className="note-source-title">
            当前资料:{documentTitle ?? '未选择资料'}
            </p>
            {loadError && <p role="alert">{loadError}</p>}
            <div className = "note-mode-switch">
              <button
                type="button"
                aria-pressed={!isNotesPage}
                onClick={() => 
                  setIsNotesPage(false)}
                >
                编辑
              </button>
              <button
                type="button"
                aria-pressed={isNotesPage}
                onClick={() => 
                  setIsNotesPage(true)}
                >
                笔记
              </button>
            </div>
            <NoteOrganization key={documentId ?? 'empty'} documentId={documentId ?? ''} title={documentTitle}
              note={note} disabled={editDisabled || saveDisabled || organizeDisabled || !documentId} showOrganize={!isNotesPage} onChange={onNoteChange}
              onPendingChange={onOrganizingChange}
              onResultReady={() => setIsNotesPage(true)}>
              {({ controls, result, hasResult }) => <>
            <div className="note-edit-page" hidden={isNotesPage}>
            <textarea
              className="note-editor"
              aria-label="我的笔记"
              placeholder="记录重点、例子和疑问"
              value={note}
              disabled={editDisabled}
              onChange={(event) => onNoteChange(event.target.value)}
            />
            <p>已输入 {note.length} 个字符</p> 
            </div>
            {controls}
            <div className="note-reading-page" hidden={!isNotesPage} aria-label="笔记正文" onClick={event => {
              const href = (event.target as Element).closest('a')?.getAttribute('href');
              if (onSource && href?.startsWith('#study-pdf?')) {
                event.preventDefault();
                onSource(new URLSearchParams(href.slice('#study-pdf?'.length)));
              }
            }}>
              {hasResult ? result : <MarkdownPreview content={note || '暂无笔记'} />}
            </div>
              </>}
            </NoteOrganization>
            {isNotesPage && <div className="note-page-actions">
            <div className="note-actions">
              <button
                className="note-save"
                type="button"
                onClick={onSave}
                disabled={saveDisabled}
              >
                保存全部资料与笔记
              </button>
              <button
                className="note-export"
                type="button"
                disabled={Boolean(exportDisabledReason) || !documentId}
                aria-describedby={exportDisabledReason ? exportHelpId : undefined}
                onClick={handleExport}
              >
                导出 Markdown
              </button>
            </div>
            {saveMessage && <p role="status">{saveMessage}</p>}
            {exportDisabledReason && <p className="note-export-hint" id={exportHelpId}>{exportDisabledReason}</p>}
            {visibleExportResult && (
              <p
                className="note-export-feedback"
                role={visibleExportResult.ok ? 'status' : 'alert'}
              >
                {visibleExportResult.ok
                  ? `已发起下载：${visibleExportResult.fileName}`
                  : visibleExportResult.message}
              </p>
            )}
            </div>}
            </div>    
      </section> 
  );
}
