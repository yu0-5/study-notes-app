import { useState } from 'react';
import type { Evidence } from '../../shared/agent';
import type { MaterialBlock } from '../../shared/blocks';
import type { RightPanel } from '../components/RightWorkspace';
import type { StudyDocument } from '../types/document';

type Mark = { id: string; page: number; offset: number; length: number };

// 引用只切换阅读器，主资料仍决定笔记、课堂、测验和研读任务的归属。
export function useWorkspaceNavigation(documents: StudyDocument[], selectedId: string) {
  const [isLibraryOpen, setIsLibraryOpen] = useState(false);
  const [activePanel, setActivePanel] = useState<RightPanel>('ai');
  const [resumeId, setResumeId] = useState('');
  const [lessonRequest, setLessonRequest] = useState<{ goal: string; version: number }>();
  const [lessonVisited, setLessonVisited] = useState(false);
  const [referenceId, setReferenceId] = useState('');
  const [pageNumbers, setPageNumbers] = useState<Record<string, number>>({});
  const [focus, setFocus] = useState<Mark>();
  const [target, setTarget] = useState<{ docId: string; block: MaterialBlock }>();
  const reference = documents.find(d => d.id === referenceId && d.id !== selectedId);
  const chosen = target?.docId === selectedId ? target.block : undefined;

  function changePanel(panel: RightPanel) {
    if (panel === 'lesson') setLessonVisited(true);
    setActivePanel(panel);
  }

  function teach(block: MaterialBlock) {
    setIsLibraryOpen(false);
    setLessonRequest(undefined);
    setResumeId('');
    setTarget({ docId: selectedId, block });
    changePanel('lesson');
  }

  function setPage(id: string, page: number, mark?: Mark) {
    setPageNumbers(previous => ({ ...previous, [id]: page }));
    setFocus(mark);
  }

  function showPage(id: string, page: number, mark?: Mark) {
    setIsLibraryOpen(false);
    setReferenceId(id === selectedId ? '' : id);
    setPage(id, page, mark);
  }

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
    showPage(doc.id, page, quote && Number.isInteger(offset) && offset >= 0 && text.startsWith(quote, offset)
      ? { id: doc.id, page, offset, length: quote.length } : undefined);
  }

  function locate(evidence: Evidence, quote?: string) {
    const { page, documentId: id } = evidence;
    const doc = documents.find(d => d.id === id);
    if (!doc || !page) return;
    const text = doc.content.split('\f')[page - 1] ?? '';
    const offset = evidence.pageOffset ?? text.indexOf(evidence.text);
    const within = quote ? evidence.text.indexOf(quote) : -1;
    const valid = offset >= 0 && text.startsWith(evidence.text, offset);
    showPage(id, page, valid ? {
      id, page, offset: offset + Math.max(0, within),
      length: quote && within >= 0 ? quote.length : evidence.text.length,
    } : undefined);
  }

  function clearReference() {
    setReferenceId('');
    setFocus(undefined);
  }

  function resetReader() {
    clearReference();
    setResumeId('');
    setTarget(undefined);
    setLessonRequest(undefined);
    setLessonVisited(activePanel === 'lesson');
  }

  function forgetDocument(id: string) {
    if (id === selectedId) resetReader();
    else if (id === referenceId) clearReference();
    setPageNumbers(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  return {
    isLibraryOpen, setIsLibraryOpen, activePanel, changePanel, chosen, teach,
    resumeId, lessonRequest, lessonVisited,
    continueLesson(id: string) { resetReader(); setResumeId(id); changePanel('lesson'); },
    explain(goal: string) {
      setResumeId('');
      setTarget(undefined);
      setLessonRequest(prev => ({ goal, version: (prev?.version ?? 0) + 1 }));
      setIsLibraryOpen(false);
      changePanel('lesson');
    },
    releaseTarget: () => setTarget(undefined),
    reference, focus, pageNumbers, setPage, showPage, openSource, locate,
    clearReference, resetReader, forgetDocument,
  };
}

export type WorkspaceNavigation = ReturnType<typeof useWorkspaceNavigation>;
