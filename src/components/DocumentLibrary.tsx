import { useMemo, type ComponentProps } from 'react';
import { initialProjects } from '../data/initialProjects';
import { DocumentSidebar } from './DocumentSidebar';

type DocumentLibraryProps = Pick<
  ComponentProps<typeof DocumentSidebar>,
  'documents' | 'selectedId' | 'searchQuery' | 'importMessage' | 'onSelect' | 'onImport' | 'onDelete'
> & {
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
      <DocumentSidebar
        documents={visibleDocuments}
        selectedId={selectedId}
        importMessage={importMessage}
        importDisabled={disabled}
        onSelect={onSelect}
        onImport={onImport}
        searchQuery={searchQuery}
        projects={initialProjects}
        deleteDisabled={disabled}
        onDelete={onDelete}
      />
    </section>
  );
}
