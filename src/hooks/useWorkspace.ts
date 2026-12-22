import { jsonRequest } from '../services/apiClient';
import type { CloudSession } from '../services/cloudWorkspace';
import type { Flashcard } from '../../shared/cards';
import { mistakeKey, recordMistakes, type Choice, type SolvedQuestion } from '../../shared/quiz';
import type { StudyPlan } from '../../shared/plan';
import { removePlanSource } from '../utils/planBuilder';
import { updatePdfPage, type PdfUpdate } from '../utils/pdfReview';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { DocumentImportResult, StudyDocument } from '../types/document';
import { demoDocuments } from '../data/demoDocuments';
import {
  loadWorkspace, type WorkspaceLoadResult,
  WORKSPACE_STORAGE_KEY,
  workspaceChangedSince,
} from '../services/workspaceStorage';
import { readSession, writeSession } from '../services/sessionState';
import { commitWorkspace } from '../services/workspaceCommit';
import { readDocument, validateTextFile } from '../services/documentImport';

export const WORKSPACE_CONFLICT_MESSAGE =
  '另一个标签页已保存更新，当前修改未写入。仍可预览和导出当前草稿；请先保留修改，再刷新页面合并。';

function serializeNotes(notes: Record<string, string>): string {
  const normalizedNotes = Object.fromEntries(
    Object.entries(notes)
      .filter(([, content]) => content !== '')
      .sort(([idA], [idB]) => idA.localeCompare(idB)),
  );

  return JSON.stringify(normalizedNotes);
}

export function useWorkspace(cloud?: CloudSession) {
  const [loadResult] = useState<WorkspaceLoadResult>(() => cloud
    ? { ...cloud.initial, error: '' } : loadWorkspace());
  // 记录本标签页读取时的修订号；保存前比较，避免旧快照覆盖其他标签页的新内容。
  const revision = useRef(loadResult.revision);

  const [documents, setDocuments] =
    useState<StudyDocument[]>(loadResult.documents);

  const [selectedId, setSelectedId] =
    useState(() => {
      const saved = readSession<string>('study-selected-document');
      return saved && loadResult.documents.some(d => d.id === saved)
        ? saved
        : loadResult.documents[0]?.id ?? '';
    });

  const [notesById, setNotesById] =
    useState<Record<string, string>>(loadResult.notes);

  // PDF 提取文本可能很长，编辑笔记时复用已有的资料快照。
  const documentSnapshot = useMemo(() => JSON.stringify(documents), [documents]);
  const noteSnapshot = useMemo(() => serializeNotes(notesById), [notesById]);
  const [cards, setCards] = useState(loadResult.cards ?? []);
  const [mistakes, setMistakes] = useState(loadResult.mistakes ?? []);
  const mistakeSnapshot = useMemo(() => JSON.stringify(mistakes), [mistakes]);
  const [savedSnapshot, setSavedSnapshot] = useState({ documentSnapshot, noteSnapshot, mistakeSnapshot, revision: loadResult.revision });

  const [plan, setPlan] = useState(loadResult.plan);
  const [planWarning, setPlanWarning] = useState(loadResult.planWarning);
  const [saveMessage, setSaveMessage] = useState(loadResult.mistakeWarning ?? '');
  const [importMessage, setImportMessage] = useState('');
  const [isReadingFile, setIsReadingFile] = useState(false);
  // 本标签页发现其他标签页已写入新版本，阻止继续保存以免静默覆盖。
  const [conflict, setConflict] = useState(false);

  const [pdfFiles, setPdfFiles] = useState(() => new Map<string, Blob>());
  const savedPdfIds = useRef(new Set(loadResult.documents.filter(d => d.format === 'pdf').map(d => d.id)));
  const saving = useRef(false);
  const [isSaving, setIsSaving] = useState(false);

  // 读取失败与保存冲突分开：冲突不阻断预览、编辑和导出，只阻止覆盖存档。
  const loadError = loadResult.error;
  const saveConflict = conflict ? (cloud ? '其他设备已更新，已保留本页修改。请打开账号面板处理冲突。' : WORKSPACE_CONFLICT_MESSAGE) : '';
  const selectedDocument = documents.find((doc) => doc.id === selectedId);
  const note = notesById[selectedId] ?? '';

  // 其他标签页保存成功时会触发 storage 事件；只提示，不自动覆盖本页未保存的修改。
  useEffect(() => {
    if (cloud) return;
    function handleStorage(event: StorageEvent) {
      if (event.storageArea === localStorage && event.key === WORKSPACE_STORAGE_KEY &&
        workspaceChangedSince(revision.current)) {
        setConflict(true);
      }
    }
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [cloud]);

  // 记住当前打开的资料，刷新后回到同一份，而不是总是回到列表第一份。
  useEffect(() => { writeSession('study-selected-document', selectedId); }, [selectedId]);

  const mistakesDirty = mistakeSnapshot !== savedSnapshot.mistakeSnapshot;
  const hasUnsavedDocuments = documentSnapshot !== savedSnapshot.documentSnapshot;
  const hasNewDocuments = useMemo(() => {
    const saved = JSON.parse(savedSnapshot.documentSnapshot) as StudyDocument[];
    const savedIds = new Set(saved.map(d => d.id));
    return documents.some(d => !savedIds.has(d.id));
  }, [documents, savedSnapshot.documentSnapshot]);
  // 冲突只阻止保存，不清空本页的未保存标记。
  const hasUnsavedChanges = !loadResult.error &&
    (mistakesDirty || hasUnsavedDocuments || noteSnapshot !== savedSnapshot.noteSnapshot);


  const [recent, setRecent] = useState(() => {
    const ids = cloud?.recent ?? readSession<unknown>('study-recent');
    return Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id === 'string'))].slice(0, 30) : [];
  });
  const recentDocuments = useMemo(() => {
    const byId = new Map(documents.map(d => [d.id, d]));
    return [...recent.flatMap(id => byId.get(id) ?? []), ...documents.filter(d => !recent.includes(d.id))];
  }, [documents, recent]);

  function markRead(id: string) {
    setRecent(previous => [id, ...previous.filter(i => i !== id)].slice(0, 30));
    if (cloud && !hasNewDocuments) void jsonRequest('/api/workspace/recent/' + encodeURIComponent(id), 'POST').catch(() => {});
  }
  useEffect(() => { writeSession('study-recent', recent); }, [recent]);

  function selectDocument(id: string) {
    markRead(id);
    setSelectedId(id);
  }

  function loadDemoDocument() {
    if (loadResult.error || saving.current || isReadingFile) return;
    const demo = documents.find(d => d.id === demoDocuments[0].id) ?? demoDocuments[0];
    if (!documents.some(d => d.id === demo.id)) setDocuments(previous => [demo, ...previous]);
    if (documents.some(d => d.id === demo.id)) markRead(demo.id);
    else setRecent(prev => [demo.id, ...prev.filter(id => id !== demo.id)].slice(0, 30));
    setSelectedId(demo.id);
    setImportMessage(cloud ? '已载入演示讲义，稍后自动同步' : '已载入演示讲义；研读完成后会保存到当前浏览器');
    setSaveMessage('');
  }

  function importFailed(message: string): DocumentImportResult {
    setImportMessage(message);
    return { ok: false, message };
  }

  async function importDocument(file: File, onPreview?: (doc: StudyDocument) => void): Promise<DocumentImportResult> {
    if (loadError) {
      return importFailed('读取异常尚未解决，暂时无法导入资料');
    }

    if (isReadingFile) {
      return { ok: false, message: '正在导入资料，请稍后再试' };
    }

    if (saving.current) return importFailed('正在保存，请稍后再导入');
    const errorMessage = validateTextFile(file);

    if (errorMessage) {
      return importFailed(errorMessage);
    }

    setIsReadingFile(true);
    setImportMessage('正在读取并检查文件...');

    try {
      const newDocument = await readDocument(file, setImportMessage, onPreview);
      if (newDocument.format === 'pdf') {
        setPdfFiles(previous => new Map(previous).set(newDocument.id, file));
      }
      setDocuments((previous) => [newDocument, ...previous]);
      setRecent(prev => [newDocument.id, ...prev.filter(id => id !== newDocument.id)].slice(0, 30));
      setSelectedId(newDocument.id);
      setSaveMessage('');
      setImportMessage(`已导入:${newDocument.title}`);

      return { ok: true, document: newDocument };
    } catch (error) {
      return importFailed(error instanceof Error ? error.message : '读取文件失败，请检查文件格式或内容');
    } finally {
      setIsReadingFile(false);
    }
  }

  function updateDocumentNote(id: string, content: string): boolean {
    if (loadError || !documents.some((doc) => doc.id === id)) {
      return false;
    }

    setNotesById((previous) => ({
      ...previous,
      [id]: content,
    }));
    setSaveMessage('');

    return true;
  }

  function appendNote(text: string, targetId = selectedId) {
    if (!documents.some(d => d.id === targetId) || loadError || isReadingFile) return { ok: false, message: '目标资料不存在或当前无法加入笔记' };
    const targetNote = notesById[targetId] ?? '';
    const content = targetNote.trim() ? `${targetNote}\n\n${text}` : text;
    if (Array.from(content).length > 20000) return { ok: false, message: '加入后笔记超过 20000 个字符，请先精简笔记' };
    const ok = updateDocumentNote(targetId, content);
    return { ok, message: ok ? '已加入笔记，可继续摘录' : '加入失败，请重试' };
  }

  function deleteDocument(id: string): boolean {
    if (
      loadError ||
      isReadingFile || saving.current ||
      !documents.some((doc) => doc.id === id)
    ) {
      return false;
    }

    const remainingDocuments = documents.filter((doc) => doc.id !== id);

    setDocuments(remainingDocuments);
    setRecent(prev => prev.filter(key => key !== id));
    setMistakes(previous => previous.filter(m => m.question.evidence.documentId !== id));
    setCards(previous => previous.filter(card => card.documentId !== id));
    setPlan(previous => removePlanSource(previous, id));
    setPdfFiles(previous => {
      if (!previous.has(id)) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    });

    setNotesById((previous) => {
      const nextNotes = { ...previous };
      delete nextNotes[id];
      return nextNotes;
    });

    if (selectedId === id) {
      setSelectedId(remainingDocuments[0]?.id ?? '');
    }

    setImportMessage('');
    setSaveMessage('');

    return true;
  }

  async function persist(nextPlan: StudyPlan | undefined, nextCards = cards): Promise<boolean> {
    if (loadResult.error) {
      setSaveMessage('读取异常尚未解决，暂时无法保存笔记');
      return false;
    }

    if (isReadingFile) {
      setSaveMessage('正在读取文件，请稍后保存笔记');
      return false;
    }

    if (saving.current || conflict) return false;
    saving.current = true;
    setIsSaving(true);
    try {
      const notesOnly = cloud && !hasUnsavedDocuments && !mistakesDirty && nextPlan === plan && nextCards === cards && noteSnapshot !== savedSnapshot.noteSnapshot;
      const result = await commitWorkspace({
        previousNotes: notesOnly ? JSON.parse(savedSnapshot.noteSnapshot) : undefined,
        revision: revision.current, documents, notes: notesById, plan: nextPlan,
        mistakes, cards: nextCards, pdfFiles, savedPdfIds: savedPdfIds.current,
      }, (nextRevision, ids) => {
        revision.current = nextRevision;
        savedPdfIds.current = ids;
        setConflict(false);
        setCards(nextCards);
        setPlan(nextPlan);
        setPlanWarning(undefined);
        setSavedSnapshot({ documentSnapshot, noteSnapshot, mistakeSnapshot, revision: nextRevision });
        if (cloud && hasNewDocuments && recent[0]) {
          void jsonRequest('/api/workspace/recent/' + encodeURIComponent(recent[0]), 'POST').catch(() => {});
        }
        setSaveMessage(cloud ? '已同步到账号' : mistakesDirty ? '资料、笔记与错题已保存到当前浏览器' : '全部笔记已保存到当前浏览器');
      }, Boolean(cloud));
      if (result === 'conflict') {
        setConflict(true);
        return false;
      }
      if (result === 'cleanup-failed') setSaveMessage('资料和笔记已保存，旧 PDF 缓存清理失败');
      return true;
    } catch (error) {
      if (!cloud && workspaceChangedSince(revision.current)) {
        setConflict(true);
      } else {
        if (cloud) {
          const message = error instanceof Error && !(error instanceof TypeError) ? error.message : '暂时无法连接账号服务';
          setSaveMessage(message + '。修改仍在本页，可在账号面板下载草稿或重试。');
        } else {
          console.error('保存笔记失败', error);
          setSaveMessage('保存失败，修改仍保留在当前页面，可导出草稿后重试');
        }
      }
      return false;
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  }

  // 每次编辑后等待暂停输入。失败时不循环重试，保留手动保存和导出入口。
  const attempted = useRef<{ documents: StudyDocument[]; notes: typeof notesById; mistakes: typeof mistakes } | null>(null);
  const autoSave = useEffectEvent(() => { void persist(plan); });
  useEffect(() => {
    if (!cloud || !hasUnsavedChanges || conflict || isReadingFile || isSaving) return;
    const last = attempted.current;
    if (last?.documents === documents && last.notes === notesById && last.mistakes === mistakes) return;
    const timer = window.setTimeout(() => {
      attempted.current = { documents, notes: notesById, mistakes };
      autoSave();
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [cloud, hasUnsavedChanges, conflict, isReadingFile, isSaving, documents, notesById, mistakes]);
  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsavedChanges]);

  return {
    documents, recentDocuments, revision: savedSnapshot.revision, awaitingSync: Boolean(cloud && hasNewDocuments),
    selectedId,
    notesById,
    selectedDocument,
    note,
    loadError,
    saveConflict,
    saveMessage: saveConflict || saveMessage,
    importMessage,
    isReadingFile,
    isSaving,
    pdfFiles,
    updatePdf(id: string, change: PdfUpdate) {
      setDocuments(previous => previous.map(doc => doc.id === id ? updatePdfPage(doc, change) : doc));
      setSaveMessage('');
    },
    hasUnsavedChanges,
    hasUnsavedDocuments,
    hasNewDocuments,
    selectDocument,
    loadDemoDocument,
    importDocument,
    updateDocumentNote, appendNote,
    deleteDocument,
    plan,
    planWarning,
    mistakes, mistakesDirty,
    recordAnswers(questions: SolvedQuestion[], answers: Choice[]) {
      setMistakes(prev => recordMistakes(prev, questions, answers));
      setSaveMessage('');
    },
    forgetMistake(key: string) {
      setMistakes(prev => prev.filter(item => mistakeKey(item.question) !== key));
      setSaveMessage('');
    },
    cards, cardWarning: loadResult.cardWarning,
    saveCards: (next: Flashcard[]) => persist(plan, next),
    savePlan: (next?: StudyPlan) => persist(next),
    saveNotes: () => persist(plan),
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
