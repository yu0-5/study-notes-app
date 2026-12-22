import type { CloudSession } from './services/cloudWorkspace';
import { AccountPanel } from './features/account/AccountPanel';
import { Activity, lazy, Suspense, useEffect, useRef, useState } from 'react';
import './styles/layout.css';
import './styles/notes.css';
import './styles/request-ui.css';
import './styles/agent.css';
import './styles/pdf.css';
import { stages, type PlanUnit } from '../shared/plan';
import { localDay, pageLabel } from './utils/planBuilder';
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
import type { SolvedQuestion } from '../shared/quiz';
import { useReviewClock } from './hooks/useReviewClock';

const ReviewPage = lazy(() => import('./components/ReviewPage'));
const KnowledgePage = lazy(() => import('./features/knowledge/KnowledgePage'));
const FlashcardDialog = lazy(() => import('./components/FlashcardDialog'));
const StudyPlanPage = lazy(async () => ({ default: (await import('./components/StudyPlanPage')).StudyPlanPage }));

function App({ cloud }: { cloud?: CloudSession }) {
  const [accountOpen, setAccountOpen] = useState(false);
  const workspace = useWorkspace(cloud);
  const {
    documents, selectedId, selectedDocument, loadError, saveMessage, importMessage,
    isReadingFile, isSaving, pdfFiles, updatePdf, hasUnsavedChanges, hasNewDocuments,
    selectDocument, loadDemoDocument, importDocument, deleteDocument,
    cards, cardWarning, saveCards, plan, planWarning, savePlan, mistakes, recordAnswers,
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
  const [sessionUnit, setSessionUnit] = useState<PlanUnit>();
  const currentUnit = sessionUnit?.documentId === selectedId && plan?.units.includes(sessionUnit)
    && !sessionUnit.completedOn ? sessionUnit : undefined;

  function openDocument(id: string) {
    navigation.resetReader();
    setSessionUnit(undefined);
    selectDocument(id);
  }

  const [isOrganizing, setIsOrganizing] = useState(false);
  const quiz = useQuiz(selectedId, recordAnswers);
  const generatingQuiz = Boolean(quiz.busy && !quiz.busy.grading);
  const agentDisabled = Boolean(loadError) || workspace.awaitingSync || isReadingFile || isOrganizing || generatingQuiz;
  const chat = useAgentRun(documents, selectedDocument, agentDisabled);

  const [searchQuery, setSearchQuery] = useState('');
  const { now, dueCards } = useReviewClock(cards);
  const [editor, setEditor] = useState<{ question?: SolvedQuestion; excerpt?: { text: string; documentId: string; page?: number } }>();
  const [demoAvailable, setDemoAvailable] = useState(() => readSession<boolean>('study-demo-mode') ?? false);
  useEffect(() => {
    if (!demoAvailable) return;
    const controller = new AbortController();
    void fetch('/api/health', { signal: controller.signal }).then(r => r.json()).then(data => {
      if (data.demo !== true) { setDemoAvailable(false); writeSession('study-demo-mode', false); }
    }).catch(() => {});
    return () => controller.abort();
  }, [demoAvailable]);
  const autoSavedReport = useRef('');
  async function openOfflineDemo() {
    try {
      const response = await fetch('/api/health');
      const data: unknown = await response.json();
      if (!response.ok || typeof data !== 'object' || data === null || !('demo' in data) || data.demo !== true) {
        window.alert('离线演示尚未启动，请先运行 npm run demo。');
        return;
      }
      setDemoAvailable(true);
      writeSession('study-demo-mode', true);
      clearReference();
      loadDemoDocument();
      changePanel('ai');
      setView('workspace');
    } catch {
      window.alert('无法连接本地服务，请先运行 npm run demo 后重试。');
    }
  }
  // 报告完成即尝试落盘，保证刷新时能同时找回新资料、PDF 原件和当前报告。
  useEffect(() => {
    const completed = chat.records.at(-1);
    if (!completed || completed.status !== 'completed' || !hasNewDocuments || isSaving || isReadingFile ||
      autoSavedReport.current === completed.id) return;
    autoSavedReport.current = completed.id;
    void handleSaveWorkspace();
  }, [chat.records, hasNewDocuments, isSaving, isReadingFile, handleSaveWorkspace]);
  const cardDisabled = Boolean(loadError) || isReadingFile || isSaving;
  const [view, setView] = useState<'home' | 'workspace' | 'plan' | 'cards' | 'knowledge'>(() => {
    const saved = readSession<string>('study-view');
    if (cloud && saved === 'knowledge') return 'knowledge';
    return saved === 'workspace' || saved === 'plan' || saved === 'cards' ? saved : 'home';
  });
  // 刷新后回到之前的页面；会话结束自动清除，不影响工作区存档。
  useEffect(() => { writeSession('study-view', view); }, [view]);
  const [homeRequest, setHomeRequest] = useState('');

  function openUnit(unit: PlanUnit) {
    if (!plan || !documents.some(d => d.id === unit.documentId)) return;
    openDocument(unit.documentId);
    setSessionUnit(unit);
    if (unit.pages) setPage(unit.documentId, unit.pages.from);
    const goal = ['学习目标是' + plan.goal + '。', pageLabel(unit.pages), stages[unit.stage].prompt].filter(Boolean);
    chat.prepareUnit(unit.documentId, unit.pages, goal.join(' '));
    setIsLibraryOpen(false);
    changePanel(unit.stage === 'recall' ? 'quiz' : 'ai');
    setView('workspace');
  }

  async function finishUnit() {
    if (!plan || !currentUnit || isSaving || isReadingFile) return;
    if (hasUnsavedChanges && !window.confirm('更新进度时会一并保存当前资料和笔记，继续吗？')) return;
    const updated = plan.units.map(u => u === currentUnit ? { ...u, completedOn: localDay() } : u);
    if (await savePlan({ ...plan, units: updated })) {
      setView('plan');
    } else {
      window.alert('本次进度未保存，原计划仍在。请检查存储空间、连接和同步状态后重试。');
    }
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

    chat.changeDraft(pendingRequest, imported.document.id);
    setHomeRequest('');
    setSearchQuery('');
    clearReference();
    setIsLibraryOpen(imported.document.format !== 'pdf');
    changePanel('ai');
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
          aria-expanded={view === 'workspace' && isLibraryOpen}
          aria-controls="document-library"
          onClick={() => {
            setView('workspace');
            setIsLibraryOpen(view !== 'workspace' || !isLibraryOpen);
          }}
        >
          资料
        </button>
        {cloud && <button type="button" aria-current={view === 'knowledge' ? 'page' : undefined}
          onClick={() => setView('knowledge')}>知识库</button>}
        <button type="button" aria-current={view === 'plan' ? 'page' : undefined}
          disabled={isReadingFile || isSaving} onClick={() => setView('plan')}>计划</button>
        <button type="button" aria-current={view === 'cards' ? 'page' : undefined}
          onClick={() => setView('cards')}>复习{dueCards > 0 && <span aria-hidden="true" className="review-count">{dueCards}</span>}</button>
        {cloud && <button className="account-trigger" type="button" onClick={() => setAccountOpen(true)}>
          账号<span>{workspace.saveConflict ? '有冲突' : isSaving ? '同步中' : hasUnsavedChanges ? '待同步' : '历史'}</span>
        </button>}
      </nav>
      {cloud && accountOpen && <AccountPanel cloud={cloud} workspace={workspace} onClose={() => setAccountOpen(false)}
        onContinue={item => {
          setAccountOpen(false);
          openDocument(item.documentId);
          setIsLibraryOpen(false);
          if (item.kind === 'lesson') navigation.continueLesson(item.id);
          else changePanel('ai');
          setView('workspace');
        }} />}
      {editor && <Suspense fallback={<p role="status">正在打开制卡窗口…</p>}>
        <FlashcardDialog question={editor.question} excerpt={editor.excerpt} documents={documents} selectedId={selectedId}
          initialPage={pageNumbers[selectedId]} cards={cards} disabled={cardDisabled}
          hasChanges={hasUnsavedChanges} onClose={() => setEditor(undefined)} onSave={saveCards} />
      </Suspense>}

      <div className={`app-main${view !== 'workspace' ? ' app-main--home' : ''}${demoAvailable ? ' app-main--demo' : ''}`}>
        {demoAvailable && <p className="demo-mode-banner" role="status">
          离线演示：资料研读与互动课堂使用内置内容，笔记整理、随堂测验和 AI 拟题仍需配置密钥。
        </p>}
        {cloud && <Activity mode={view === 'knowledge' ? 'visible' : 'hidden'}>
          <Suspense fallback={<p role="status">正在打开知识库…</p>}>
            <KnowledgePage workspace={workspace} modelBusy={chat.isReplying || isOrganizing || generatingQuiz || lessonBusy}
              onLibrary={() => { setIsLibraryOpen(true); setView('workspace'); }}
              onOpen={(id, mark) => {
                openDocument(id);
                setIsLibraryOpen(false);
                if (mark) setPage(id, mark.page, { id, ...mark });
                changePanel(mark ? 'ai' : 'notes');
                setView('workspace');
              }} />
          </Suspense>
        </Activity>}
        {view === 'cards' && <Suspense fallback={<p role="status">正在打开复习页…</p>}>
          <ReviewPage cards={cards} now={now} documents={documents} warning={loadError || cardWarning}
            disabled={cardDisabled || !!editor} hasChanges={hasUnsavedChanges} onSave={saveCards}
            onCreate={() => setEditor({})} onHome={() => setView('home')}
            onSource={({ documentId, page }) => {
              openDocument(documentId);
              if (page) setPage(documentId, page);
              setIsLibraryOpen(false);
              setView('workspace');
            }} />
        </Suspense>}
        {view === 'plan' && <Suspense fallback={<p role="status">正在打开学习计划…</p>}>
          <StudyPlanPage dueCards={dueCards} onCards={() => setView('cards')} documents={documents} selectedId={selectedId} plan={plan}
          warning={loadError || planWarning} disabled={isSaving || isReadingFile || Boolean(loadError)}
          hasChanges={hasUnsavedChanges} onSave={savePlan} onOpen={openUnit}
          onBack={() => setView(selectedDocument ? 'workspace' : 'home')} /></Suspense>}
        {view === 'home' && (
          <HomePage
            plan={plan} onPlan={() => setView('plan')}
            documents={workspace.recentDocuments}
            document={selectedDocument}
            request={homeRequest}
            onRequestChange={setHomeRequest}
            onStart={() => {
              if (!selectedDocument || !homeRequest.trim() || chat.sourceError || chat.isReplying || agentDisabled) return;
              clearReference();
              void chat.send(homeRequest);
              setHomeRequest('');
              setIsLibraryOpen(false);
              changePanel('ai');
              setView('workspace');
            }}
            disabled={agentDisabled || chat.isReplying}
            message={loadError || chat.sourceError || (workspace.awaitingSync && (saveMessage || '资料同步后即可开始研读')) || importMessage}
            onImport={handleImportDocument}
            onLoadDemo={cloud && !cloud.demo ? undefined : () => void openOfflineDemo()}
            onOpenDocument={(id) => {
              openDocument(id);
              setIsLibraryOpen(false);
              changePanel('ai');
              setView('workspace');
            }}
          />
        )}
        <header className="app-header" hidden={view !== 'workspace'}>
          <h1>AI资料研读工作台</h1>
          <p>{selectedDocument?.title ?? '请选择或导入学习资料'}</p>
          {hasUnsavedChanges && <button type="button" className="finish-unit" disabled={isSaving || isReadingFile}
            onClick={() => void handleSaveWorkspace()}>{isSaving ? '正在保存…' : '保存资料与笔记'}</button>}
          {(activePanel === 'ai' || activePanel === 'lesson') && saveMessage && <p role="status">{saveMessage}</p>}
          {currentUnit && <button className="finish-unit" type="button" disabled={isSaving || isReadingFile}
            onClick={finishUnit}><span>{stages[currentUnit.stage].name} · </span>完成任务 ✓</button>}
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
            visible={view === 'workspace'} isOrganizing={isOrganizing} onOrganizingChange={setIsOrganizing}
            onLessonBusy={setLessonBusy} onImport={handleImportDocument} onCard={question => setEditor({ question })} />
        </div>
      </div>
      <SelectionNoteAction key={selectedId} enabled={view === 'workspace' && Boolean(selectedDocument) && !loadError && !isReadingFile}
        onCreateCard={(text, targetId = selectedId, page) => setEditor({ excerpt: { text, documentId: targetId, page: page ?? pageNumbers[targetId] } })}
        onOpenNotes={(targetId) => { if (targetId) selectDocument(targetId); changePanel('notes'); }}
        onAppend={workspace.appendNote} />
    </div>
  );
}
export default App;
