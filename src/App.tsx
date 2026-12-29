import type { CloudSession } from './services/cloudWorkspace';
import { AccountPanel } from './features/account/AccountPanel';
import { Activity, lazy, Suspense, useEffect, useRef, useState } from 'react';
import './styles/layout.css';
import './styles/notes.css';
import './styles/request-ui.css';
import './styles/agent.css';
import './styles/pdf.css';
import { StudyPanels } from './components/StudyPanels';
import { useWorkspaceNavigation } from './hooks/useWorkspaceNavigation';
import { DocumentReader } from './components/DocumentReader';
import { DocumentLibrary } from './components/DocumentLibrary';
import { HomePage } from './components/HomePage';
import { useQuiz } from './hooks/useQuiz';
import { useWorkspace } from './hooks/useWorkspace';
import { useAgentRun } from './hooks/useAgentRun';
import { SelectionNoteAction } from './components/SelectionNoteAction';
import { readSession, writeSession } from './services/sessionState';
import type { StudyDocument } from './types/document';

const HistoryPage = lazy(() => import('./features/account/HistoryPage'));
const KnowledgePage = lazy(() => import('./features/knowledge/KnowledgePage'));

function App({ cloud, demo = false, suspended = false }: { cloud?: CloudSession; demo?: boolean; suspended?: boolean }) {
  const [accountOpen, setAccountOpen] = useState(false);
  const workspace = useWorkspace(cloud);
  const {
    documents, selectedId, selectedDocument, loadError, saveMessage, importMessage,
    isReadingFile, isSaving, pdfFiles, updatePdf, hasUnsavedChanges, hasNewDocuments,
    selectDocument, loadDemoDocument, importDocument, deleteDocument,
    cards, plan, mistakes, recordAnswers,
    saveNotes: handleSaveWorkspace,
  } = workspace;
  const navigation = useWorkspaceNavigation(documents, selectedId);
  const {
    reference, focus, pageNumbers, setPage, clearReference, activePanel, changePanel,
    isLibraryOpen, setIsLibraryOpen,
  } = navigation;
  const [lessonBusy, setLessonBusy] = useState(false);
  const [preview, setPreview] = useState<{ doc: StudyDocument; file: File }>();
  const reading = preview?.doc ?? reference ?? selectedDocument;
  const [lessonWorking, setLessonWorking] = useState(false);
  const [homeMode, setHomeMode] = useState<'ai' | 'lesson'>('ai');

  function openDocument(id: string) {
    if (id !== selectedId) navigation.resetReader();
    selectDocument(id);
  }

  const [isOrganizing, setIsOrganizing] = useState(false);
  const quiz = useQuiz(selectedId, recordAnswers);
  const generatingQuiz = Boolean(quiz.busy && !quiz.busy.grading);
  const agentDisabled = Boolean(loadError) || workspace.awaitingSync || isReadingFile || isOrganizing || generatingQuiz || lessonWorking;
  const chat = useAgentRun(documents, selectedDocument, agentDisabled);

  const [searchQuery, setSearchQuery] = useState('');
  const demoAvailable = cloud?.demo ?? demo;
  const autoSavedReport = useRef('');
  function openOfflineDemo() {
    if (!demoAvailable) return;
    navigation.resetReader();
    loadDemoDocument();
    changePanel(homeMode);
    setView('workspace');
  }
  // 报告完成即尝试落盘，保证刷新时能同时找回新资料、PDF 原件和当前报告。
  useEffect(() => {
    const completed = chat.records.at(-1);
    if (!completed || completed.status !== 'completed' || !hasNewDocuments || isSaving || isReadingFile ||
      autoSavedReport.current === completed.id) return;
    autoSavedReport.current = completed.id;
    void handleSaveWorkspace();
  }, [chat.records, hasNewDocuments, isSaving, isReadingFile, handleSaveWorkspace]);
  const [view, setView] = useState<'home' | 'workspace' | 'search' | 'history'>(() => {
    const saved = readSession<string>('study-view');
    if (cloud && (saved === 'knowledge' || saved === 'search')) return 'search';
    if (cloud && saved === 'history') return 'history';
    return saved === 'workspace' ? saved : 'home';
  });
  useEffect(() => { writeSession('study-view', view); }, [view]);
  const [homeRequest, setHomeRequest] = useState('');
  const [searchSeed, setSearchSeed] = useState<{ query: string }>();

  function searchSources(question?: string) {
    if (question?.trim()) setSearchSeed({ query: question.trim().slice(0, 300) });
    setView('search');
  }

  function showDocument(id: string, panel: 'ai' | 'notes' | 'lesson') {
    openDocument(id);
    setIsLibraryOpen(false);
    changePanel(panel);
    setView('workspace');
  }

  async function handleImportDocument(file: File) {
    const pendingRequest = view === 'home' ? homeRequest : chat.draft;
    let previewed = false;
    const imported = await importDocument(file, doc => {
      previewed = true;
      setPreview({ doc, file });
      setIsLibraryOpen(false);
      setView('workspace');
    });
    setPreview(undefined);
    if (!imported.ok) {
      if (previewed) {
        setView(view);
        window.alert(imported.message);
      }
      return imported;
    }

    navigation.resetReader();
    const teach = view === 'home' && homeMode === 'lesson';
    if (teach) navigation.explain(pendingRequest);
    else chat.changeDraft(pendingRequest, imported.document.id);
    setHomeRequest('');
    setSearchQuery('');
    setIsLibraryOpen(!teach && imported.document.format !== 'pdf');
    if (!teach) changePanel('ai');
    setView('workspace');
    return imported;
  }

  // 删除是跨模块操作，统一协调资料、笔记和对话清理。
  function handleDeleteDocument(id: string) {
    if (loadError || isReadingFile) return;

    const target = documents.find((doc) => doc.id === id);

    if (!target) return;

    const confirmed = window.confirm(
      `删除“${target.title}”、关联笔记及本页对话？\n` +
        (cards.some(c => c.documentId === id) ? '该资料的闪卡和复习进度也会移除。' : '') +
        (mistakes.some(m => m.question.evidence.documentId === id) ? '该资料的错题也会移除。' : '') +
        (plan?.units.some(u => u.documentId === id) ? '该资料的计划任务也会移除。' : '') +
        (cloud ? '该资料的研读、课堂记录和笔记将随自动同步一起删除。' : '该资料正在进行的问答会停止，未保存的笔记也会移除。删除结果需要点击保存后才会持久化。'),
    );

    if (!confirmed || !deleteDocument(id)) return;

    quiz.clearDocument(id);
    chat.clearDocument(id);
    navigation.forgetDocument(id);
    if (selectedId === id) setSearchQuery('');
  }

  return (
    <div className="app-shell">
      <nav className="app-rail" aria-label="工作台工具">
        <span className="app-brand" title="StudyNotes">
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
          aria-current={view === 'workspace' || view === 'search' ? 'page' : undefined}
          aria-expanded={view === 'workspace' && isLibraryOpen}
          aria-controls="document-library"
          onClick={() => {
            setView('workspace');
            setIsLibraryOpen(view !== 'workspace' || !isLibraryOpen);
          }}
        >
          资料
        </button>
        {cloud && <button type="button" aria-current={view === 'history' ? 'page' : undefined}
          onClick={() => setView('history')}>学习历史</button>}
        {cloud && <button className="account-trigger" type="button" onClick={() => setAccountOpen(true)}>
          账号<span>{workspace.saveConflict ? '有冲突' : isSaving ? '同步中' : hasUnsavedChanges ? '待同步' : '已同步'}</span>
        </button>}
      </nav>
      {cloud && accountOpen && <AccountPanel cloud={cloud} workspace={workspace} onClose={() => setAccountOpen(false)}
        onHistory={() => { setAccountOpen(false); setView('history'); }} />}

      <div className={`app-main${view !== 'workspace' ? ' app-main--home' : ''}${demoAvailable ? ' app-main--demo' : ''}`}>
        {demoAvailable && <p className="demo-mode-banner" role="status">
          离线演示使用内置讲义和模拟语音。笔记整理与课后练习需要另行配置模型。
        </p>}
        {cloud && view === 'history' && <Suspense fallback={<p role="status">正在打开学习历史…</p>}>
          <HistoryPage workspace={workspace} onNote={id => showDocument(id, 'notes')}
            onContinue={item => {
              showDocument(item.documentId, item.kind === 'lesson' ? 'lesson' : 'ai');
              if (item.kind === 'lesson') navigation.continueLesson(item.id);
            }} />
        </Suspense>}
        {cloud && <Activity mode={view === 'search' ? 'visible' : 'hidden'}>
          <Suspense fallback={<p role="status">正在打开资料检索…</p>}>
            <KnowledgePage key={searchSeed?.query} workspace={workspace} seed={searchSeed}
              modelBusy={chat.isReplying || isOrganizing || generatingQuiz || lessonWorking}
              onLibrary={() => { setIsLibraryOpen(true); setView('workspace'); }}
              onOpen={(id, mark) => {
                showDocument(id, mark ? 'ai' : 'notes');
                if (mark) setPage(id, mark.page, { id, ...mark });
              }}
              onExplain={lessonBusy ? undefined : (hit, query, mark) => {
                showDocument(hit.documentId, 'lesson');
                setPage(hit.documentId, mark.page, { id: hit.documentId, ...mark });
                chat.focusSource(hit.documentId, hit.page);
                navigation.explain(query + '\n请结合这段原文逐步讲解：' + hit.text.slice(0, 400));
              }} />
          </Suspense>
        </Activity>}
        {view === 'home' && (
          <HomePage
            mode={homeMode} onMode={setHomeMode}
            onReopen={cloud ? item => {
              showDocument(item.documentId, 'lesson');
              navigation.continueLesson(item.id);
            } : undefined}
            onSearch={cloud ? () => searchSources(homeRequest) : undefined}
            onResume={lessonBusy ? () => { changePanel('lesson'); setView('workspace'); } : undefined}
            documents={workspace.recentDocuments}
            document={selectedDocument}
            request={homeRequest}
            onRequestChange={setHomeRequest}
            onStart={() => {
              if (!selectedDocument || !homeRequest.trim() || chat.sourceError || chat.isReplying || agentDisabled) return;
              clearReference();
              if (homeMode === 'lesson') navigation.explain(homeRequest);
              else void chat.send(homeRequest);
              setHomeRequest('');
              setIsLibraryOpen(false);
              changePanel(homeMode);
              setView('workspace');
            }}
            disabled={agentDisabled || chat.isReplying || (lessonBusy && homeMode === 'lesson')}
            message={loadError || chat.sourceError || (workspace.awaitingSync && (saveMessage || '资料同步后即可开始研读')) || importMessage}
            onImport={handleImportDocument}
            onLoadDemo={demoAvailable ? openOfflineDemo : undefined}
            onOpenDocument={id => {
              const active = lessonBusy && selectedId === id;
              showDocument(id, active ? 'lesson' : homeMode);
              if (!active && homeRequest.trim()) {
                if (homeMode === 'lesson') navigation.explain(homeRequest);
                else chat.changeDraft(homeRequest, id);
                setHomeRequest('');
              }
            }}
          />
        )}
        <header className="app-header" hidden={view !== 'workspace'}>
          <h1>StudyNotes</h1>
          <p>{selectedDocument?.title ?? '请选择或导入学习资料'}</p>
          {hasUnsavedChanges && <button type="button" className="save-workspace" disabled={isSaving || isReadingFile}
            onClick={() => void handleSaveWorkspace()}>{isSaving ? '正在保存…' : '保存资料与笔记'}</button>}
          {(activePanel === 'ai' || activePanel === 'lesson') && saveMessage && <p role="status">{saveMessage}</p>}
          <div className="workspace-actions">
            {cloud && <button type="button" onClick={() => searchSources()}>检索原文</button>}
            {selectedDocument && activePanel !== 'quiz' && <button type="button"
              onClick={() => { setIsLibraryOpen(false); changePanel('quiz'); }}>课后练习</button>}
          </div>
        </header>

        <div
          className={isLibraryOpen ? 'workspace workspace--library-open' : 'workspace'}
          hidden={view !== 'workspace'}
        >
          <DocumentLibrary
            documents={workspace.recentDocuments}
            selectedId={selectedId}
            isOpen={isLibraryOpen}
            searchQuery={searchQuery}
            importMessage={importMessage}
            disabled={Boolean(loadError) || isReadingFile || isSaving}
            onClose={() => setIsLibraryOpen(false)}
            onSearchChange={setSearchQuery}
            onSelect={openDocument}
            onImport={handleImportDocument}
            onDelete={handleDeleteDocument}
          />
          {view === 'workspace' && <DocumentReader document={reading} onUpdate={loadError ? undefined : updatePdf}
            mark={focus && focus.id === reading?.id && focus.page === (pageNumbers[focus.id] ?? 1) ? focus : undefined}
            actions={{ teach: !reference && !preview && !lessonBusy ? navigation.teach : undefined }}
            loadingMessage={preview ? importMessage : undefined} original={preview?.file ?? (reading && pdfFiles.get(reading.id))}
            page={reading ? pageNumbers[reading.id] ?? 1 : 1}
            onPage={page => { if (reading) setPage(reading.id, page); }}
            onBack={reference ? clearReference : undefined} />}
          <StudyPanels workspace={workspace} navigation={navigation} chat={chat} quiz={quiz}
            visible={view === 'workspace' && !accountOpen && !suspended} lessonBusy={lessonBusy} lessonWorking={lessonWorking}
            onSearch={cloud ? searchSources : undefined} onLessonWorking={setLessonWorking}
            isOrganizing={isOrganizing} onOrganizingChange={setIsOrganizing}
            onLessonBusy={setLessonBusy} onImport={handleImportDocument} />
        </div>
      </div>
      <SelectionNoteAction key={selectedId} enabled={view === 'workspace' && Boolean(selectedDocument) && !loadError && !isReadingFile}
        onOpenNotes={(targetId) => { if (targetId) openDocument(targetId); changePanel('notes'); }}
        onAppend={workspace.appendNote} />
    </div>
  );
}
export default App;
