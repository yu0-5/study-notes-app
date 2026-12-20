import { DOCUMENT_ACCEPT } from '../utils/textFile';
import { useRef } from 'react';
import type { StudyDocument } from '../types/document';

type DocumentSidebarProps = {
  documents: StudyDocument[];
  selectedId: string;
  importMessage: string;
  importDisabled: boolean;
  onSelect: (id: string) => void;
  onImport: (file: File) => void;
  searchQuery: string;
  deleteDisabled: boolean;
  onDelete: (id: string) => void;
};

export function DocumentSidebar({
  documents, selectedId, importMessage, importDisabled, onSelect, onImport,
  searchQuery, deleteDisabled, onDelete,
}: DocumentSidebarProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const hasSearch = searchQuery.trim() !== '';

  return (
    <aside className="workspace-column">
      <h2 className="column-title">我的资料</h2>
      <div className="panel sidebar">
        <label className="sr-only" htmlFor="documents-file">导入学习资料</label>
        <input ref={fileRef} hidden id="documents-file" type="file" accept={DOCUMENT_ACCEPT}
          disabled={importDisabled} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onImport(file);
          }} />
        <button type="button" className="library-upload" disabled={importDisabled}
          onClick={() => fileRef.current?.click()}>＋ 添加资料</button>
        <p role="status">{importMessage}</p>
        <p role="status">显示 {documents.length} 份资料</p>
        {documents.length === 0 ? <p>{hasSearch ? '没有匹配的资料，请更换关键词' : '暂无资料，请先导入'}</p> : (
          <ul className="project-documents">
            {documents.map(doc => <li key={doc.id} className="document-row">
              <button type="button" className={doc.id === selectedId ? 'document-title document-active' : 'document-title'}
                aria-current={doc.id === selectedId ? 'true' : undefined} onClick={() => onSelect(doc.id)}>{doc.title}</button>
              <button type="button" className="document-delete" disabled={deleteDisabled}
                aria-label={`删除资料：${doc.title}`} onClick={() => onDelete(doc.id)}>删除</button>
            </li>)}
          </ul>
        )}
      </div>
    </aside>
  );
}
