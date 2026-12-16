import { mistakeSchema, type Mistake } from '../../shared/quiz';
import { planSchema, type StudyPlan } from '../../shared/plan';
import { PAGE_BREAK } from '../../shared/pdf';
import { DEFAULT_PROJECT_ID } from '../data/initialProjects';
import type { StudyDocument } from '../types/document';
import { initialDocuments } from '../data/initialDocuments';

const WORKSPACE_STORAGE_KEY = 'study-workspace-v1';
const LEGACY_NOTES_STORAGE_KEY = 'study-notes';

type WorkspaceLoadResult = {
  mistakes?: Mistake[];
  mistakeWarning?: string;
  plan?: StudyPlan;
  planWarning?: string;
  documents: StudyDocument[];
  notes: Record<string, string>;
  error: string;
};

type NotesLoadResult = {
  notes: Record<string, string>;
  error: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

// 没有新版工作台数据时，兼容此前单独保存的笔记。
function loadNotes(): NotesLoadResult {
  try {
    const savedContent = localStorage.getItem(LEGACY_NOTES_STORAGE_KEY);

    if (savedContent === null) {
      return { notes: {}, error: '' };
    }

    const parsed: unknown = JSON.parse(savedContent);

    if (
      !isRecord(parsed) ||
      !Object.values(parsed).every((value) => typeof value === 'string')
    ) {
      throw new Error('保存的笔记数据格式有误');
    }

    return { notes: parsed as Record<string, string>, error: '' };
  } catch (error) {
    console.error('读取笔记失败', error);

    return {
      notes: {},
      error: '读取笔记失败，编辑和保存已暂停，请排查后刷新重试',
    };
  }
}

export function loadWorkspace(): WorkspaceLoadResult {
  try {
    const savedContent = localStorage.getItem(WORKSPACE_STORAGE_KEY);

    if (savedContent === null) {
      const oldResult = loadNotes();

      return {
        documents: initialDocuments,
        notes: oldResult.notes,
        error: oldResult.error,
      };
    }

    const parsed: unknown = JSON.parse(savedContent);

    if (
      !isRecord(parsed) ||
      !Array.isArray(parsed.documents) ||
      !parsed.documents.every(
        (doc: unknown) =>
          isRecord(doc) &&
          typeof doc.id === 'string' &&
          doc.id.trim() !== '' &&
          typeof doc.title === 'string' &&
          typeof doc.content === 'string'&&
          (
            doc.projectId === undefined ||
            (typeof doc.projectId === 'string' && 
              doc.projectId.trim() !== ''
            )
          )
          &&(
            doc.format === undefined ||
            doc.format === 'text' ||
            doc.format === 'markdown' ||
            doc.format === 'pdf'
          )
      ) ||
      !isRecord(parsed.notes) ||
      !Object.values(parsed.notes).every((value) => typeof value === 'string')
    ) {
      throw new Error('保存的工作台数据格式有误');
    }

    const savedDocuments: StudyDocument[] = parsed.documents.map(
      (doc) => ({
        id: doc.id,
        projectId: doc.projectId ?? DEFAULT_PROJECT_ID,
        title: doc.title,
        content: doc.content,
        format:doc.format ?? 'text'

  })
);
    const ids = savedDocuments.map((doc) => doc.id);

    if (new Set(ids).size !== ids.length) {
      throw new Error('保存的工作台数据中存在重复的文档 ID');
    }

    // 旧存档没有计划。计划损坏时仍允许打开独立的资料与笔记。
    const byId = new Map(savedDocuments.map(d => [d.id, d]));
    const rawMistakes: unknown[] = Array.isArray(parsed.mistakes) ? parsed.mistakes : [];
    const mistakes: Mistake[] = [];
    const pageCounts = new Map<string, number>();
    for (const raw of rawMistakes) {
      const entry = mistakeSchema.safeParse(raw);
      if (!entry.success) continue;
      const { documentId, page } = entry.data.question.evidence;
      const doc = byId.get(documentId);
      if (!doc) continue;
      if (doc.format === 'pdf') {
        const count = pageCounts.get(doc.id) ?? doc.content.split(PAGE_BREAK).length;
        pageCounts.set(doc.id, count);
        if (!page || page > count) continue;
      } else if (page) continue;
      mistakes.push(entry.data);
    }
    const result = planSchema.safeParse(parsed.plan);
    const valid = result.success && result.data.units.every(unit => {
      const source = savedDocuments.find(doc => doc.id === unit.documentId);
      if (!source) return false;
      if (source.format !== 'pdf') return !unit.pages;
      const count = pageCounts.get(source.id) ?? source.content.split(PAGE_BREAK).length;
      pageCounts.set(source.id, count);
      return unit.pages && unit.pages.to <= count;
    });
    return {
      ...(mistakes.length ? { mistakes } : {}),
      ...(parsed.mistakes !== undefined && (!Array.isArray(parsed.mistakes) || mistakes.length !== rawMistakes.length)
        ? { mistakeWarning: '部分错题无法恢复，已跳过异常记录。' } : {}),
      ...(valid ? { plan: result.data } : parsed.plan === undefined ? {} :
        { planWarning: '保存的学习计划不完整，已跳过。资料与笔记仍可使用。' }),
      documents: savedDocuments,
      notes: parsed.notes as Record<string, string>,
      error: '',
    };
  } catch (error) {
    console.error('读取工作台失败', error);

    return {
      documents: initialDocuments,
      notes: {},
      error: '读取工作台失败，编辑和保存已暂停，请排查后刷新重试',
    };
  }
}

// 由 App 捕获写入异常，并更新页面提示。
export function saveWorkspace(
  documents: StudyDocument[],
  notes: Record<string, string>,
  plan?: StudyPlan,
  mistakes?: Mistake[],
): void {
  const json = JSON.stringify({ documents, notes, plan, mistakes: mistakes?.length ? mistakes : undefined });
  localStorage.setItem(WORKSPACE_STORAGE_KEY, json);
}
