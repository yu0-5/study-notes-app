import { lazy, Suspense } from 'react';
import type { LearningAgent } from '../hooks/useAgentRun';
import type { QuizController } from '../hooks/useQuiz';
import type { Workspace } from '../hooks/useWorkspace';
import type { WorkspaceNavigation } from '../hooks/useWorkspaceNavigation';
import type { DocumentImporter } from '../types/document';
import { scopePdf } from '../utils/agentInput';
import { downloadMarkdownNote, type NoteExportResult } from '../utils/noteExport';
import { AgentAssistantPanel } from './AgentAssistantPanel';
import { NoteEditor } from './NoteEditor';
import { RightWorkspace } from './RightWorkspace';
import { SourceScope } from './SourceScope';

const QuizPanel = lazy(async () => ({ default: (await import('./QuizPanel')).QuizPanel }));
const LessonPanel = lazy(() => import('../features/lesson/LessonPanel'));

type StudyPanelsProps = {
  workspace: Workspace;
  navigation: WorkspaceNavigation;
  chat: LearningAgent;
  quiz: QuizController;
  visible: boolean;
  isOrganizing: boolean;
  onOrganizingChange: (busy: boolean) => void;
  onLessonBusy: (busy: boolean) => void;
  onImport: DocumentImporter;
  lessonBusy: boolean;
  lessonWorking: boolean;
  onLessonWorking: (busy: boolean) => void;
  onSearch?: (question: string) => void;
};

export function StudyPanels({
  workspace, navigation, chat, quiz, visible, isOrganizing,
  onOrganizingChange, onLessonBusy, onImport, lessonBusy, lessonWorking, onLessonWorking, onSearch,
}: StudyPanelsProps) {
  const {
    documents, selectedId, selectedDocument, note, loadError, isReadingFile, isSaving,
    mistakes, mistakesDirty, forgetMistake, saveMessage, hasUnsavedChanges,
    updateDocumentNote, saveNotes,
  } = workspace;
  const { activePanel, chosen, changePanel, releaseTarget, setIsLibraryOpen, openSource, locate } = navigation;
  const generatingQuiz = Boolean(quiz.busy && !quiz.busy.grading);
  const disabled = Boolean(loadError) || workspace.awaitingSync || isReadingFile || isOrganizing || generatingQuiz;
  const lessonScope = selectedDocument && chosen
    ? [{ ...scopePdf(selectedDocument, { from: chosen.page, to: chosen.page }), focusBlock: chosen.id }]
    : chat.scope;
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

  return (
    <RightWorkspace
      activePanel={activePanel}
      onPanelChange={changePanel}
      lessonPanel={!navigation.lessonVisited && activePanel !== 'lesson' ? null : !selectedDocument ? <p>请先导入或选择一份学习资料。</p> :
        <Suspense fallback={<p role="status">正在打开课堂…</p>}>
          {!chosen && !navigation.resumeId && !lessonBusy && activePanel === 'lesson' &&
            <SourceScope agent={chat} document={selectedDocument} documents={documents} disabled={disabled} />}
          <LessonPanel key={JSON.stringify([selectedId, chosen?.id, navigation.resumeId, navigation.lessonRequest?.version])}
            resumeId={navigation.resumeId} primaryId={selectedId} scope={lessonScope}
            visible={visible && activePanel === 'lesson'} onModelBusy={onLessonWorking}
            initialGoal={navigation.lessonRequest?.goal || chat.draft || chat.records.at(-1)?.goal}
            onPractice={goal => {
              if (chosen && selectedDocument.format === 'pdf') chat.setRange(selectedId, { from: chosen.page, to: chosen.page });
              quiz.preparePractice(goal);
              changePanel('quiz');
            }}
            focus={chosen} onRelease={releaseTarget} onBusy={onLessonBusy}
            onNote={text => workspace.appendNote(text).ok}
            disabled={disabled || chat.isReplying}
            onStart={() => setIsLibraryOpen(false)}
            onCitation={locate} />
        </Suspense>}
      quizPanel={activePanel !== 'quiz' ? null : !quizSource ? <p>请先导入或选择一份学习资料。</p> :
        <Suspense fallback={<p role="status">正在打开练习…</p>}>
          <QuizPanel key={selectedId} quiz={quiz} source={quizSource} range={chat.ranges?.[selectedId]}
            onRange={range => chat.setRange(selectedId, range)}
            onPage={page => navigation.showPage(selectedId, page)}
            disabled={Boolean(loadError) || isSaving || isReadingFile} modelBusy={chat.isReplying || isOrganizing || lessonWorking}
            mistakes={mistakes.filter(m => m.question.evidence.documentId === selectedId)}
            dirty={mistakesDirty} saveMessage={saveMessage} onSave={saveNotes} onForget={forgetMistake} />
        </Suspense>}
      aiPanel={
        <AgentAssistantPanel
          document={selectedDocument}
          documents={documents}
          active={visible && activePanel === 'ai'}
          disabled={disabled || lessonWorking}
          agent={chat}
          onSearch={onSearch}
          onExplain={lessonBusy ? undefined : navigation.explain}
          onImport={onImport}
          onRunStart={() => setIsLibraryOpen(false)}
          onPdfCitation={(_id, _page, evidence, quote) => locate(evidence, quote)}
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
          onNoteChange={content => updateDocumentNote(selectedId, content)}
          onSave={saveNotes}
          exportDisabledReason={exportDisabledReason}
          onExport={handleExportNote}
          organizeDisabled={chat.isReplying || generatingQuiz || lessonWorking}
          onOrganizingChange={onOrganizingChange}
        />
      }
    />
  );
}
