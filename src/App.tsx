import { useEffect, useState } from 'react';
import './App.css';
import './request-ui.css';
import './agent.css';
import './pdf.css';
import { DocumentReader } from './components/DocumentReader';
import { NoteEditor } from './components/NoteEditor';

import { DocumentLibrary } from './components/DocumentLibrary';

import { HomePage } from './components/HomePage';
import { RightWorkspace, type RightPanel } from './components/RightWorkspace';
import { useWorkspace } from './hooks/useWorkspace';
import { useAgentRun } from './hooks/useAgentRun';
import { AgentAssistantPanel } from './components/AgentAssistantPanel';
import { SelectionNoteAction } from './components/SelectionNoteAction';
import { downloadMarkdownNote, type NoteExportResult } from './utils/noteExport';

function App() {
  const {
    documents,
    selectedId,

    selectedDocument,
    note,
    notesById,
    loadError,
    saveMessage,
    importMessage,
    isReadingFile,
    pdfFiles,
    isSaving,
    hasUnsavedChanges,
    selectDocument,
    importDocument,
    updateDocumentNote,
    deleteDocument,
    saveNotes: handleSaveWorkspace,
  } = useWorkspace();

  // 引用只切换左侧阅读器，保留右侧主资料的任务和笔记归属。
  const [referenceId, setReferenceId] = useState('');
  const [pageNumbers, setPageNumbers] = useState<Record<string, number>>({});
  const reference = documents.find(d => d.id === referenceId && d.id !== selectedId);
  const reading = reference ?? selectedDocument;
  function openDocument(id: string) {
    setReferenceId('');
    selectDocument(id);
  }

  const [isOrganizing, setIsOrganizing] = useState(false);
  const chat = useAgentRun(documents, selectedDocument, Boolean(loadError) || isReadingFile || isOrganizing);

  const exportDisabledReason = loadError
    ? '读取异常尚未解决，暂时无法导出笔记'
    : isReadingFile
      ? '正在导入资料，请稍后导出笔记'
      : !selectedDocument
        ? '请选择资料后导出笔记'
        : note.trim() === ''
          ? '先写下一些笔记再导出'
          : '';

  const [searchQuery, setSearchQuery] = useState('');
  const [isLibraryOpen, setIsLibraryOpen] = useState(false);
  const [view, setView] = useState<'home' | 'workspace'>('home');
  const [activePanel, setActivePanel] = useState<RightPanel>('ai');
  const [homeRequest, setHomeRequest] = useState('');

  async function handleImportDocument(file: File) {
    const pendingRequest = view === 'home' ? homeRequest : chat.draft;
    const imported = await importDocument(file);

    if (!imported.ok) {
      return imported;
    }

    chat.changeDraft(pendingRequest, imported.document.id);
    setHomeRequest('');
    setSearchQuery('');
    setReferenceId('');
    setIsLibraryOpen(imported.document.format !== 'pdf');
    setActivePanel('ai');
    setView('workspace');
    return imported;
  }

  function handleNoteChange(content: string) {
    updateDocumentNote(selectedId, content);
  }

  function handleExportNote(): NoteExportResult {
    if (exportDisabledReason || !selectedDocument) {
      return {
        ok: false,
        message: exportDisabledReason || '请选择资料后导出笔记',
      };
    }

    try {
      // 使用当前内存中的笔记，保留未保存的编辑；不改变保存快照。
      const fileName = downloadMarkdownNote(selectedDocument.title, note);
      return { ok: true, fileName };
    } catch {
      return {
        ok: false,
        message: '导出失败，请重试；当前笔记仍保留在页面中',
      };
    }
  }

  // 删除是跨模块操作，统一协调资料、笔记和对话清理。
  function handleDeleteDocument(id: string) {
    if (loadError || isReadingFile) {
      return;
    }

    const target = documents.find((doc) => doc.id === id);

    if (!target) {
      return;
    }

    const confirmed = window.confirm(
      `删除“${target.title}”、关联笔记及本页对话？\n` +
        '该资料正在进行的问答会停止，未保存的笔记也会移除。删除结果需要点击保存后才会持久化。',
    );

    if (!confirmed) {
      return;
    }

    const deleted = deleteDocument(id);

    if (!deleted) {
      return;
    }

    chat.clearDocument(id);
    if (id === selectedId || id === referenceId) setReferenceId('');
    setPageNumbers(prev => { const next = { ...prev }; delete next[id]; return next; });

    if (selectedId === id) setSearchQuery('');
  }

  useEffect(() => {
    if (!hasUnsavedChanges) {
      return;
    }

    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }

    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [hasUnsavedChanges]);

  return (
    <div className="app-shell">
      <nav className="app-rail" aria-label="工作台工具">
        <span className="app-brand" title="AI资料研读工作台">
          研
        </span>

        <button
          type="button"
          aria-current={view === 'home' ? 'page' : undefined}
          onClick={() => setView('home')}
        >
          首页
        </button>

        <button
          type="button"
          aria-expanded={isLibraryOpen}
          aria-controls="document-library"
          onClick={() => {
            setView('workspace');
            setIsLibraryOpen(view === 'home' ? true : !isLibraryOpen);
          }}
        >
          资料
        </button>
      </nav>

      <div
        className={
          view === 'home'
            ? 'app-main app-main--home'
            : 'app-main'
        }
      >
        {view === 'home' && (
          <HomePage
            documents={documents}
            document={selectedDocument}
            request={homeRequest}
            onRequestChange={setHomeRequest}
            onStart={() => {
              if (!selectedDocument || !homeRequest.trim() || chat.sourceError || chat.isReplying || loadError || isReadingFile || isOrganizing) return;
              setReferenceId('');
              void chat.send(homeRequest);
              setHomeRequest('');
              setIsLibraryOpen(false);
              setActivePanel('ai');
              setView('workspace');
            }}
            disabled={isReadingFile || Boolean(loadError) || chat.isReplying || isOrganizing}
            message={loadError || chat.sourceError || importMessage}
            onImport={handleImportDocument}
            onOpenDocument={(id) => {
              openDocument(id);
              setIsLibraryOpen(false);
              setActivePanel('ai');
              setView('workspace');
            }}
          />
        )}
        <header className="app-header" hidden={view === 'home'}>
          <h1>AI资料研读工作台</h1>
          <p>{selectedDocument?.title ?? '请选择或导入学习资料'}</p>
        </header>

        <div
          className={
            isLibraryOpen
              ? 'workspace workspace--library-open'
              : 'workspace'
          }
          hidden={view === 'home'}
        >
          <DocumentLibrary
            documents={documents}
            selectedId={selectedId}
            isOpen={isLibraryOpen}
            searchQuery={searchQuery}
            importMessage={importMessage}
            disabled={Boolean(loadError) || isReadingFile}
            onClose={() => setIsLibraryOpen(false)}
            onSearchChange={setSearchQuery}
            onSelect={openDocument}
            onImport={handleImportDocument}
            onDelete={handleDeleteDocument}
          />
          {view === 'workspace' && <DocumentReader document={reading} original={reading && pdfFiles.get(reading.id)}
            page={reading ? pageNumbers[reading.id] ?? 1 : 1}
            onPage={page => { if (reading) setPageNumbers(prev => ({ ...prev, [reading.id]: page })); }}
            onBack={reference ? () => setReferenceId('') : undefined} />}
          <RightWorkspace
            activePanel={activePanel}
            onPanelChange={setActivePanel}
            aiPanel={
              <AgentAssistantPanel
                document={selectedDocument}
                documents={documents}
                active={view === 'workspace' && activePanel === 'ai'}
                disabled={Boolean(loadError) || isReadingFile || isOrganizing}
                agent={chat}
                onImport={handleImportDocument}
                onRunStart={() => setIsLibraryOpen(false)}
                onPdfCitation={(id, page) => {
                  setIsLibraryOpen(false);
                  setReferenceId(id === selectedId ? '' : id);
                  setPageNumbers(prev => ({ ...prev, [id]: page }));
                }}
              />
            }
            notesPanel={
              <NoteEditor
                key={selectedDocument?.id ?? 'empty'}
                documentId={selectedDocument?.id ?? null}
                documentTitle={selectedDocument?.title ?? '未选择资料'}
                note={note}
                loadError={loadError}
                editDisabled={Boolean(loadError) || !selectedDocument}
                saveDisabled={Boolean(loadError) || isReadingFile || isSaving}
                saveMessage={
                  hasUnsavedChanges
                    ? `有修改尚未保存${saveMessage ? `; ${saveMessage}` : ''}`
                    : saveMessage
                }
                onNoteChange={handleNoteChange}
                onSave={handleSaveWorkspace}
                exportDisabledReason={exportDisabledReason}
                onExport={handleExportNote}
                organizeDisabled={chat.isReplying}
                onOrganizingChange={setIsOrganizing}
              />
            }
          />
        </div>
      </div>
      <SelectionNoteAction key={selectedId} enabled={view === 'workspace' && Boolean(selectedDocument) && !loadError && !isReadingFile}
        onOpenNotes={(targetId) => { if (targetId) selectDocument(targetId); setActivePanel('notes'); }}
        onAppend={(text, targetId = selectedId) => {
          if (!documents.some(d => d.id === targetId) || loadError || isReadingFile) return { ok: false, message: '目标资料不存在或当前无法加入笔记' };
          const targetNote = notesById[targetId] ?? '';
          const content = targetNote.trim() ? `${targetNote}\n\n${text}` : text;
          if (Array.from(content).length > 20000) return { ok: false, message: '加入后笔记超过 20000 个字符，请先精简笔记' };
          const ok = updateDocumentNote(targetId, content);
          return { ok, message: ok ? '已加入笔记，可继续摘录' : '加入失败，请重试' };
        }} />
    </div>
  );
}
export default App;
