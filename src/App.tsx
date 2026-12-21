import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import './App.css';
import './request-ui.css';
import './agent.css';
import './pdf.css';
import { stages, type PlanUnit } from '../shared/plan';
import { localDay, pageLabel } from './utils/planBuilder';
import type { Evidence } from '../shared/agent';
import type { MaterialBlock } from '../shared/blocks';
import { scopePdf } from './utils/agentInput';
import { DocumentReader } from './components/DocumentReader';
import { NoteEditor } from './components/NoteEditor';

import { DocumentLibrary } from './components/DocumentLibrary';

import { HomePage } from './components/HomePage';
import { RightWorkspace, type RightPanel } from './components/RightWorkspace';
import { useQuiz } from './hooks/useQuiz';
import { useWorkspace } from './hooks/useWorkspace';
import { useAgentRun } from './hooks/useAgentRun';
import { AgentAssistantPanel } from './components/AgentAssistantPanel';
import { SelectionNoteAction } from './components/SelectionNoteAction';
import { readSession, writeSession } from './services/sessionState';
import { downloadMarkdownNote, type NoteExportResult } from './utils/noteExport';

import type { StudyDocument } from './types/document';
import type { SolvedQuestion } from '../shared/quiz';
import { useReviewClock } from './hooks/useReviewClock';

const ReviewPage = lazy(() => import('./components/ReviewPage'));
const FlashcardDialog = lazy(() => import('./components/FlashcardDialog'));
const QuizPanel = lazy(async () => ({ default: (await import('./components/QuizPanel')).QuizPanel }));
const LessonPanel = lazy(() => import('./features/lesson/LessonPanel'));
const StudyPlanPage = lazy(async () => ({ default: (await import('./components/StudyPlanPage')).StudyPlanPage }));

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
    pdfFiles, updatePdf,
    isSaving,
    hasUnsavedChanges,
    hasNewDocuments,
    selectDocument,
    loadDemoDocument,
    importDocument,
    updateDocumentNote,
    deleteDocument,
    cards, cardWarning, saveCards,
    plan, planWarning, savePlan,
    mistakes, mistakesDirty, recordAnswers, forgetMistake,
    saveNotes: handleSaveWorkspace,
  } = useWorkspace();

  // 引用只切换左侧阅读器，保留右侧主资料的任务和笔记归属。
  const [referenceId, setReferenceId] = useState('');
  const [target, setTarget] = useState<{ docId:string; block:MaterialBlock }>();
  const [lessonBusy,setLessonBusy] = useState(false);
  const [focus,setFocus] = useState<{id:string; page:number; offset:number; length:number}>();
  const [pageNumbers, setPageNumbers] = useState<Record<string, number>>({});
  const reference = documents.find(d => d.id === referenceId && d.id !== selectedId);
  const [preview, setPreview] = useState<{ doc: StudyDocument; file: File }>();
  const reading = preview?.doc ?? reference ?? selectedDocument;
  const [sessionUnit, setSessionUnit] = useState<PlanUnit>();
  const currentUnit = sessionUnit?.documentId === selectedId && plan?.units.includes(sessionUnit)
    && !sessionUnit.completedOn ? sessionUnit : undefined;

  function openSource(params: URLSearchParams) {
    const doc = documents.find(d => d.id === params.get('documentId') && d.format === 'pdf');
    const page = Number(params.get('page'));
    const offset = Number(params.get('offset'));
    const quote = params.get('quote');
    const text = doc?.content.split('\f')[page - 1];
    if (!doc || text === undefined || !Number.isInteger(page)) {
      window.alert('找不到对应的资料或页码');
      return;
    }
    setIsLibraryOpen(false);
    setReferenceId(doc.id === selectedId ? '' : doc.id);
    setPageNumbers(prev => ({ ...prev, [doc.id]: page }));
    setFocus(quote && Number.isInteger(offset) && offset >= 0 && text.startsWith(quote, offset)
      ? { id: doc.id, page, offset, length: quote.length } : undefined);
  }

  function locate(evidence:Evidence, quote?:string) {
    const page = evidence.page;
    const doc = documents.find(d=>d.id===evidence.documentId);
    if (!doc || !page) return;
    setIsLibraryOpen(false);
    setReferenceId(doc.id === selectedId ? '' : doc.id);
    setPageNumbers(prev => ({ ...prev, [doc.id]: page }));
    const text = doc.content.split('\f')[page-1] ?? '';
    const offset = evidence.pageOffset ?? text.indexOf(evidence.text);
    const within = quote ? evidence.text.indexOf(quote) : -1;
    setFocus(offset >= 0 && text.slice(offset,offset+evidence.text.length) === evidence.text ?
      {id:doc.id,page,offset:offset + Math.max(0,within),length:within >= 0 ? quote!.length : evidence.text.length} : undefined);
  }

  function openDocument(id: string) {
    setFocus(undefined);setTarget(undefined);
    setSessionUnit(undefined);
    setReferenceId('');
    selectDocument(id);
  }

  const [isOrganizing, setIsOrganizing] = useState(false);
  const quiz = useQuiz(selectedId, recordAnswers);
  const generatingQuiz = Boolean(quiz.busy && !quiz.busy.grading);
  const chat = useAgentRun(documents, selectedDocument, Boolean(loadError) || isReadingFile || isOrganizing || generatingQuiz);

  const chosen = selectedDocument && target?.docId === selectedId ? target.block : undefined;
  const lessonScope = selectedDocument && chosen ? [{ ...scopePdf(selectedDocument,{from:chosen.page,to:chosen.page}), focusBlock:chosen.id }] : chat.scope;
  const quizSource = chat.scope.find(d => d.id === selectedId);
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
      loadDemoDocument();
      setActivePanel('ai');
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
  const [view, setView] = useState<'home' | 'workspace' | 'plan' | 'cards'>(() => {
    const saved = readSession<string>('study-view');
    return saved === 'workspace' || saved === 'plan' || saved === 'cards' ? saved : 'home';
  });
  // 刷新后回到之前的页面；会话结束自动清除，不影响工作区存档。
  useEffect(() => { writeSession('study-view', view); }, [view]);
  const [activePanel, setActivePanel] = useState<RightPanel>('ai');
  const [homeRequest, setHomeRequest] = useState('');

  function openUnit(unit: PlanUnit) {
    if (!plan || !documents.some(d => d.id === unit.documentId)) return;
    openDocument(unit.documentId);
    setSessionUnit(unit);
    if (unit.pages) {
      const page = unit.pages.from;
      setPageNumbers(prev => ({ ...prev, [unit.documentId]: page }));
    }
    const goal = ['学习目标是' + plan.goal + '。', pageLabel(unit.pages), stages[unit.stage].prompt].filter(Boolean);
    chat.prepareUnit(unit.documentId, unit.pages, goal.join(' '));
    setIsLibraryOpen(false);
    setActivePanel(unit.stage === 'recall' ? 'quiz' : 'ai');
    setView('workspace');
  }

  async function finishUnit() {
    if (!plan || !currentUnit || isSaving || isReadingFile) return;
    if (hasUnsavedChanges && !window.confirm('更新进度时会一并保存当前资料和笔记，继续吗？')) return;
    const updated = plan.units.map(u => u === currentUnit ? { ...u, completedOn: localDay() } : u);
    if (await savePlan({ ...plan, units: updated })) {
      setView('plan');
    } else {
      window.alert('本次进度未保存，原计划仍在。请检查浏览器存储空间后重试。');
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
        (cards.some(c => c.documentId === id) ? '该资料的闪卡和复习进度也会移除。' : '') +
        (mistakes.some(m => m.question.evidence.documentId === id) ? '该资料的错题也会移除。' : '') +
        (plan?.units.some(u => u.documentId === id) ? '该资料的计划任务也会移除。' : '') +
        '该资料正在进行的问答会停止，未保存的笔记也会移除。删除结果需要点击保存后才会持久化。',
    );

    if (!confirmed) {
      return;
    }

    const deleted = deleteDocument(id);

    if (!deleted) {
      return;
    }

    quiz.clearDocument(id);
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
          aria-expanded={view === 'workspace' && isLibraryOpen}
          aria-controls="document-library"
          onClick={() => {
            setView('workspace');
            setIsLibraryOpen(view !== 'workspace' || !isLibraryOpen);
          }}
        >
          资料
        </button>
        <button type="button" aria-current={view === 'plan' ? 'page' : undefined}
          disabled={isReadingFile || isSaving} onClick={() => setView('plan')}>计划</button>
        <button type="button" aria-current={view === 'cards' ? 'page' : undefined}
          onClick={() => setView('cards')}>复习{dueCards > 0 && <span aria-hidden="true" className="review-count">{dueCards}</span>}</button>
      </nav>
      {editor && <Suspense fallback={<p role="status">正在打开制卡窗口…</p>}>
        <FlashcardDialog question={editor.question} excerpt={editor.excerpt} documents={documents} selectedId={selectedId}
          initialPage={pageNumbers[selectedId]} cards={cards} disabled={cardDisabled}
          hasChanges={hasUnsavedChanges} onClose={() => setEditor(undefined)} onSave={saveCards} />
      </Suspense>}

      <div className={`app-main${view !== 'workspace' ? ' app-main--home' : ''}${demoAvailable ? ' app-main--demo' : ''}`}>
        {demoAvailable && <p className="demo-mode-banner" role="status">
          离线演示：资料研读与互动课堂使用内置内容，笔记整理、随堂测验和 AI 拟题仍需配置密钥。
        </p>}
        {view === 'cards' && <Suspense fallback={<p role="status">正在打开复习页…</p>}>
          <ReviewPage cards={cards} now={now} documents={documents} warning={loadError || cardWarning}
            disabled={cardDisabled || !!editor} hasChanges={hasUnsavedChanges} onSave={saveCards}
            onCreate={() => setEditor({})} onHome={() => setView('home')}
            onSource={({ documentId, page }) => {
              openDocument(documentId);
              if (page) setPageNumbers(prev => ({ ...prev, [documentId]: page }));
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
            documents={documents}
            document={selectedDocument}
            request={homeRequest}
            onRequestChange={setHomeRequest}
            onStart={() => {
              if (!selectedDocument || !homeRequest.trim() || chat.sourceError || chat.isReplying || loadError || isReadingFile || isOrganizing || generatingQuiz) return;
              setReferenceId('');
              void chat.send(homeRequest);
              setHomeRequest('');
              setIsLibraryOpen(false);
              setActivePanel('ai');
              setView('workspace');
            }}
            disabled={isReadingFile || Boolean(loadError) || chat.isReplying || isOrganizing || generatingQuiz}
            message={loadError || chat.sourceError || importMessage}
            onImport={handleImportDocument}
            onLoadDemo={() => void openOfflineDemo()}
            onOpenDocument={(id) => {
              openDocument(id);
              setIsLibraryOpen(false);
              setActivePanel('ai');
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
          className={
            isLibraryOpen
              ? 'workspace workspace--library-open'
              : 'workspace'
          }
          hidden={view !== 'workspace'}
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
          {view === 'workspace' && <DocumentReader document={reading} onUpdate={loadError ? undefined : updatePdf}
            mark={focus && focus.id === reading?.id && focus.page === (pageNumbers[focus.id] ?? 1) ? focus : undefined}
            actions={{ teach: !reference && !preview && !lessonBusy ? block => {
              setIsLibraryOpen(false);
              setTarget({docId:selectedId,block});
              setActivePanel('lesson');
            } : undefined }}
            loadingMessage={preview ? importMessage : undefined} original={preview?.file ?? (reading && pdfFiles.get(reading.id))}
            page={reading ? pageNumbers[reading.id] ?? 1 : 1}
            onPage={page => { setFocus(undefined); if (reading) setPageNumbers(prev => ({ ...prev, [reading.id]: page })); }}
            onBack={reference ? () => setReferenceId('') : undefined} />}
          <RightWorkspace
            activePanel={activePanel}
            onPanelChange={panel=>{ if(panel!=='lesson') setTarget(undefined);setActivePanel(panel); }}
            lessonPanel={activePanel !== 'lesson' ? null : !selectedDocument ? <p>请先导入或选择一份学习资料。</p> :
              <Suspense fallback={<p role="status">正在打开课堂…</p>}>
                <LessonPanel key={selectedId + '-' + (chosen?.id ?? '')} primaryId={selectedId} scope={lessonScope}
                  focus={chosen} onRelease={()=>setTarget(undefined)} onBusy={setLessonBusy}
                  onNote={text=>{
                    const value = note.trim() ? note+'\n\n'+text : text;
                    return Array.from(value).length <= 20000 && updateDocumentNote(selectedId,value);
                  }}
                  disabled={Boolean(loadError) || isReadingFile || isOrganizing || generatingQuiz || chat.isReplying}
                  onStart={() => setIsLibraryOpen(false)}
                  onCitation={locate} />
              </Suspense>}
            quizPanel={activePanel !== 'quiz' ? null : !quizSource ? <p>请先导入或选择一份学习资料。</p> :
              <Suspense fallback={<p role="status">正在打开测验…</p>}>
                <QuizPanel onCard={question => setEditor({ question })} key={selectedId} quiz={quiz} source={quizSource} range={chat.ranges?.[selectedId]}
                  onRange={range => chat.setRange(selectedId, range)}
                  onPage={page => {
                    setReferenceId('');
                    setIsLibraryOpen(false);
                    setPageNumbers(prev => ({ ...prev, [selectedId]: page }));
                  }}
                  disabled={Boolean(loadError) || isSaving || isReadingFile} modelBusy={chat.isReplying || isOrganizing}
                  mistakes={mistakes.filter(m => m.question.evidence.documentId === selectedId)}
                  dirty={mistakesDirty} saveMessage={saveMessage} onSave={handleSaveWorkspace} onForget={forgetMistake} />
              </Suspense>}
            aiPanel={
              <AgentAssistantPanel
                document={selectedDocument}
                documents={documents}
                active={view === 'workspace' && activePanel === 'ai'}
                disabled={Boolean(loadError) || isReadingFile || isOrganizing || generatingQuiz}
                agent={chat}
                onImport={handleImportDocument}
                onRunStart={() => setIsLibraryOpen(false)}
                onPdfCitation={(_id,_page,evidence,quote)=>locate(evidence,quote)}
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
                onSource={openSource}
                onNoteChange={handleNoteChange}
                onSave={handleSaveWorkspace}
                exportDisabledReason={exportDisabledReason}
                onExport={handleExportNote}
                organizeDisabled={chat.isReplying || generatingQuiz}
                onOrganizingChange={setIsOrganizing}
              />
            }
          />
        </div>
      </div>
      <SelectionNoteAction key={selectedId} enabled={view === 'workspace' && Boolean(selectedDocument) && !loadError && !isReadingFile}
        onCreateCard={(text, targetId = selectedId, page) => setEditor({ excerpt: { text, documentId: targetId, page: page ?? pageNumbers[targetId] } })}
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
