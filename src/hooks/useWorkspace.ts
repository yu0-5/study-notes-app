import type { Flashcard } from '../../shared/cards';
import { mistakeKey, recordMistakes, type Choice, type SolvedQuestion } from '../../shared/quiz';
import type { StudyPlan } from '../../shared/plan';
import { removePlanSource } from '../utils/planBuilder';
import { updatePdfPage, type PdfUpdate } from '../utils/pdfReview';
import { updatePdfs } from '../services/pdfStorage';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentImportResult, StudyDocument } from '../types/document';
import { demoDocuments } from '../data/demoDocuments';
import {
  loadWorkspace,
  saveWorkspace,
  workspaceChangedSince,
} from '../services/workspaceStorage';
import { readSession, writeSession } from '../services/sessionState';
import { withWorkspaceWriteLock } from '../services/workspaceLock';
import { validateTextFile } from '../utils/textFile';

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

export function useWorkspace() {
  // 1. 初始化：读取本地数据，建立唯一的数据来源。
  const [loadResult] = useState(loadWorkspace);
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
  const [savedSnapshot, setSavedSnapshot] = useState({ documentSnapshot, noteSnapshot, mistakeSnapshot });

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
  const saveConflict = conflict ? WORKSPACE_CONFLICT_MESSAGE : '';
  const selectedDocument = documents.find((doc) => doc.id === selectedId);
  const note = notesById[selectedId] ?? '';

  // 其他标签页保存成功时会触发 storage 事件；只提示，不自动覆盖本页未保存的修改。
  useEffect(() => {
    function handleStorage(event: StorageEvent) {
      if (event.storageArea === localStorage && event.key === 'study-workspace-v1' &&
        workspaceChangedSince(revision.current)) {
        setConflict(true);
      }
    }
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // 记住当前打开的资料，刷新后回到同一份，而不是总是回到列表第一份。
  useEffect(() => { writeSession('study-selected-document', selectedId); }, [selectedId]);

  const mistakesDirty = mistakeSnapshot !== savedSnapshot.mistakeSnapshot;
  const hasUnsavedDocuments = documentSnapshot !== savedSnapshot.documentSnapshot;
  const hasNewDocuments = useMemo(() => {
    const saved = JSON.parse(savedSnapshot.documentSnapshot) as StudyDocument[];
    const savedIds = new Set(saved.map(d => d.id));
    return documents.some(d => !savedIds.has(d.id));
  }, [documents, savedSnapshot.documentSnapshot]);
  // 与已保存快照比较；冲突时 loadError 只负责阻止保存，不能把未保存标记一并吞掉。
  const hasUnsavedChanges = !loadResult.error &&
    (mistakesDirty || hasUnsavedDocuments || noteSnapshot !== savedSnapshot.noteSnapshot);

  // 3. 对外提供有明确含义的操作。
  function selectDocument(id: string) {
    setSelectedId(id);
  }

  function loadDemoDocument() {
    if (loadResult.error || saving.current || isReadingFile) return;
    const demo = documents.find(d => d.id === demoDocuments[0].id) ?? demoDocuments[0];
    if (!documents.some(d => d.id === demo.id)) setDocuments(previous => [demo, ...previous]);
    setSelectedId(demo.id);
    setImportMessage('已载入演示讲义；研读完成后会保存到当前浏览器');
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

    const isPdf = file.name.toLowerCase().endsWith('.pdf');
    try {
      const id = crypto.randomUUID();
      const title = file.name.replace(/\.(txt|md|pdf)$/i, '').trim() || '未命名资料';
      const buffer = await file.arrayBuffer();
      const content = isPdf
        ? await (await import('../services/pdfDocument')).extractPdf(buffer, setImportMessage, count => {
          onPreview?.({ id, title, format: 'pdf', content: '\f'.repeat(count - 1) });
        })
        : new TextDecoder('utf-8', { fatal: true }).decode(buffer);

      if (content.includes('\u0000')) {
        return importFailed('文件包含异常内容，请选择正常的文本文件');
      }

      if (!isPdf && content.trim() === '') {
        return importFailed('文件内容为空，请选择包含正文的文件');
      }

      const newDocument: StudyDocument = {
        id, title,
        content,
        format: isPdf ? 'pdf' : file.name.toLowerCase().endsWith('.md')
          ? 'markdown'
          : 'text',
      };

      if (isPdf) {
        setPdfFiles(previous => new Map(previous).set(newDocument.id, file));
      }
      setDocuments((previous) => [newDocument, ...previous]);
      setSelectedId(newDocument.id);
      setSaveMessage('');
      setImportMessage(`已导入:${newDocument.title}`);

      return { ok: true, document: newDocument };
    } catch (error) {
      if (isPdf) return importFailed(error instanceof Error ? error.message : 'PDF 读取失败');
      console.error('读取文件失败', error);
      return importFailed('读取文件失败，请检查文件格式或内容');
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

    if (saving.current) return false;
    saving.current = true;
    setIsSaving(true);
    const ids = new Set(documents.filter(d => d.format === 'pdf').map(d => d.id));
    const added = new Map([...pdfFiles].filter(([id]) => !savedPdfIds.current.has(id)));
    const removed = [...savedPdfIds.current].filter(id => !ids.has(id));
    try {
      return await withWorkspaceWriteLock(async () => {
        // PDF 写入等待期间也可能有其他标签页提交，因此必须在同一互斥边界内复核版本。
        if (conflict || workspaceChangedSince(revision.current)) {
          setConflict(true);
          setSaveMessage(WORKSPACE_CONFLICT_MESSAGE);
          return false;
        }
        // 新原件先落盘，清单后提交；旧原件仅在新清单生效后清理。
        if (added.size) await updatePdfs(added, []);
        // 防止尚未接入 Web Locks 的旧页面在异步写入期间直接推进 localStorage。
        if (workspaceChangedSince(revision.current)) throw new Error('WORKSPACE_CONFLICT');
        const nextRevision = saveWorkspace(documents, notesById, nextPlan, mistakes, nextCards);
        if (nextRevision === null) throw new Error('工作台写入失败');
        revision.current = nextRevision;
        setConflict(false);
        setCards(nextCards);
        setPlan(nextPlan);
        setPlanWarning(undefined);
        savedPdfIds.current = ids;
        setSavedSnapshot({ documentSnapshot, noteSnapshot, mistakeSnapshot });
        setSaveMessage(mistakesDirty ? '资料、笔记与错题已保存到当前浏览器' : '全部笔记已保存到当前浏览器');
        if (removed.length) {
          try { await updatePdfs(new Map(), removed); }
          catch { setSaveMessage('资料和笔记已保存，旧 PDF 缓存清理失败'); }
        }
        return true;
      });
    } catch (error) {
      // 只回滚本次新增的原件；若有效存档已引用同 ID（极端并发/重试），必须保留。
      if (added.size) {
        const raw = localStorage.getItem('study-workspace-v1');
        let referenced = new Set<string>();
        try {
          const parsed: unknown = raw ? JSON.parse(raw) : null;
          if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { documents?: unknown }).documents)) {
            referenced = new Set(((parsed as { documents: { id?: unknown; format?: unknown }[] }).documents)
              .filter(d => d.format === 'pdf' && typeof d.id === 'string').map(d => d.id as string));
          }
        } catch { /* 损坏存档不引用任何新原件 */ }
        const orphaned = [...added.keys()].filter(id => !referenced.has(id));
        if (orphaned.length) await updatePdfs(new Map(), orphaned).catch(() => {});
      }
      if ((error instanceof Error && error.message === 'WORKSPACE_CONFLICT') || workspaceChangedSince(revision.current)) {
        setConflict(true);
        setSaveMessage(WORKSPACE_CONFLICT_MESSAGE);
      } else {
        console.error('保存笔记失败', error);
        setSaveMessage('保存失败，修改仍保留在当前页面，可导出草稿后重试');
      }
      return false;
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  }

  // 4. 暴露数据和业务操作，内部 setter 留在 Hook 中。
  return {
    documents,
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
    updateDocumentNote,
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
