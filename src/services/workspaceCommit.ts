import { putWorkspace } from './cloudWorkspace';
import { jsonRequest, VersionConflict } from './apiClient';
import type { Flashcard } from '../../shared/cards';
import type { StudyPlan } from '../../shared/plan';
import type { Mistake } from '../../shared/quiz';
import type { StudyDocument } from '../types/document';
import { updatePdfs } from './pdfStorage';
import { saveWorkspace, WORKSPACE_STORAGE_KEY, workspaceChangedSince } from './workspaceStorage';

// Chrome/Edge 的 Web Locks 提供同源跨标签页互斥；不支持时退化为当前标签页串行。
// 调用方仍需在锁内复核修订号，不能用本函数替代版本检查。
let localQueue: Promise<unknown> | null = null;

function withWorkspaceWriteLock<T>(operation: () => Promise<T>): Promise<T> {
  const locks = navigator.locks;
  if (locks) return locks.request('study-workspace-write', { mode: 'exclusive' }, operation);
  if (!localQueue) {
    // 空闲时立即进入操作，保留普通 localStorage 保存的同步提交语义，便于错误立即反馈。
    let result: Promise<T>;
    try { result = operation(); }
    catch (error) { return Promise.reject(error); }
    const pending = result.finally(() => { if (localQueue === pending) localQueue = null; });
    localQueue = pending;
    return pending;
  }
  const result = localQueue.then(operation, operation);
  const pending = result.finally(() => { if (localQueue === pending) localQueue = null; });
  localQueue = pending;
  return pending;
}

type Snapshot = {
  previousNotes?: Record<string, string>;
  revision: number;
  documents: StudyDocument[];
  notes: Record<string, string>;
  plan?: StudyPlan;
  mistakes: Mistake[];
  cards: Flashcard[];
  pdfFiles: Map<string, Blob>;
  savedPdfIds: Set<string>;
};

// 清单写入失败时，只撤回本次新增且没有被当前存档引用的原件。
async function rollbackPdfs(added: Map<string, Blob>) {
  if (!added.size) return;
  const orphaned = new Set(added.keys());
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY) ?? 'null');
    if (saved && typeof saved === 'object' && 'documents' in saved && Array.isArray(saved.documents)) {
      for (const doc of saved.documents) {
        if (doc?.format === 'pdf') orphaned.delete(doc.id);
      }
    }
  } catch {
    // 无法确认当前清单时保留原件。
    return;
  }
  if (orphaned.size) await updatePdfs(new Map(), [...orphaned]).catch(() => {});
}

export function commitWorkspace(
  snapshot: Snapshot,
  onCommitted: (revision: number, pdfIds: Set<string>) => void,
  cloud = false,
) {
  if (cloud) return saveAccount(snapshot, onCommitted);
  return withWorkspaceWriteLock(async () => {
    const { revision, documents, notes, plan, mistakes, cards, pdfFiles, savedPdfIds } = snapshot;
    if (workspaceChangedSince(revision)) return 'conflict';
    const ids = new Set(documents.filter(d => d.format === 'pdf').map(d => d.id));
    const added = new Map([...pdfFiles].filter(([id]) => !savedPdfIds.has(id)));
    const removed = [...savedPdfIds].filter(id => !ids.has(id));

    let nextRevision: number | null;
    try {
      if (added.size) await updatePdfs(added, []);
      // 旧页面可能绕过 Web Locks，在等待 IndexedDB 时写入更新的清单。
      if (workspaceChangedSince(revision)) {
        await rollbackPdfs(added);
        return 'conflict';
      }
      nextRevision = saveWorkspace(documents, notes, plan, mistakes, cards);
      if (nextRevision === null) throw new Error('工作台写入失败');
    } catch (error) {
      await rollbackPdfs(added);
      throw error;
    }

    // 清单生效就更新页面快照。清理旧原件失败不撤销已提交的笔记。
    onCommitted(nextRevision, ids);
    if (removed.length) {
      try { await updatePdfs(new Map(), removed); }
      catch { return 'cleanup-failed'; }
    }
    return 'saved';
  });
}

async function saveAccount(snapshot: Snapshot, commit: (revision: number, pdfIds: Set<string>) => void) {
  const { revision, documents, notes, plan, mistakes, cards, pdfFiles, savedPdfIds } = snapshot;
  const files = new Map([...pdfFiles].filter(([id]) => !savedPdfIds.has(id)));
  try {
    const before = snapshot.previousNotes;
    const result = before
      ? await jsonRequest<{ revision: number }>('/api/workspace/notes', 'PATCH', {
          revision, notes: Object.fromEntries(Object.entries(notes).filter(([id, value]) => (before[id] ?? '') !== value)),
        })
      : await putWorkspace({ revision, documents, notes, plan, mistakes, cards }, files);
    commit(result.revision, new Set(documents.filter(d => d.format === 'pdf').map(d => d.id)));
    return 'saved';
  } catch (error) {
    if (error instanceof VersionConflict) return 'conflict';
    throw error;
  }
}
