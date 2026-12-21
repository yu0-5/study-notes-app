import { useMemo, useRef } from 'react';
import { DOCUMENT_ACCEPT } from '../services/documentImport';
import type { StudyDocument } from '../types/document';

type DocumentLibraryProps = {
  documents: StudyDocument[];
  selectedId: string;
  importMessage: string;
  onSelect: (id: string) => void;
  onImport: (file: File) => void;
  searchQuery: string;
  onDelete: (id: string) => void;
  isOpen: boolean;
  disabled: boolean;
  onClose: () => void;
  onSearchChange: (query: string) => void;
};

export function DocumentLibrary({
  documents,
  selectedId,
  searchQuery,
  importMessage,
  isOpen,
  disabled,
  onClose,
  onSearchChange,
  onSelect,
  onImport,
  onDelete,
}: DocumentLibraryProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const keyword = searchQuery.trim().toLowerCase();
  const visibleDocuments = useMemo(
    () => documents.filter((doc) => doc.title.toLowerCase().includes(keyword)),
    [documents, keyword],
  );

  return (
    <section id="document-library" className="document-library" aria-label="资料管理" hidden={!isOpen}>
      <div className="library-header">
        <strong>资料管理</strong>
        <button type="button" onClick={onClose}>收起</button>
      </div>
      <div className="workspace-toolbar">
        <label htmlFor="document-search">搜索资料标题</label>
        <input
          id="document-search"
          type="search"
          placeholder="输入标题关键词"
          value={searchQuery}
          onChange={(event) => onSearchChange(event.target.value)}
        />
        <button type="button" disabled={searchQuery === ''} onClick={() => onSearchChange('')}>
          清空搜索
        </button>
      </div>
      <aside className="workspace-column">
        <h2 className="column-title">我的资料</h2>
        <div className="panel sidebar">
          <label className="sr-only" htmlFor="documents-file">导入学习资料</label>
          <input ref={fileRef} hidden id="documents-file" type="file" accept={DOCUMENT_ACCEPT}
            disabled={disabled} onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) onImport(file);
            }} />
          <button type="button" className="library-upload" disabled={disabled}
            onClick={() => fileRef.current?.click()}>＋ 添加资料</button>
          <p role="status">{importMessage}</p>
          <p role="status">显示 {visibleDocuments.length} 份资料</p>
          {visibleDocuments.length === 0 ? <p>{keyword ? '没有匹配的资料，请更换关键词' : '暂无资料，请先导入'}</p> : (
            <ul className="project-documents">
              {visibleDocuments.map(doc => <li key={doc.id} className="document-row">
                <button type="button" className={doc.id === selectedId ? 'document-title document-active' : 'document-title'}
                  aria-current={doc.id === selectedId ? 'true' : undefined} onClick={() => onSelect(doc.id)}>{doc.title}</button>
                <button type="button" className="document-delete" disabled={disabled}
                  aria-label={`删除资料：${doc.title}`} onClick={() => onDelete(doc.id)}>删除</button>
              </li>)}
            </ul>
          )}
        </div>
      </aside>
    </section>
  );
}
