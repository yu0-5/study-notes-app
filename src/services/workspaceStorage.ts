import { flashcardSchema, cardKey, type Flashcard } from '../../shared/cards';
import { createQuoteChecker } from '../utils/sourceQuote';
import { mistakeSchema, type Mistake } from '../../shared/quiz';
import { planSchema, type StudyPlan } from '../../shared/plan';
import { layoutSchema, validLayout } from '../../shared/blocks';
import { pdfReviewSchema } from '../utils/pdfReview';
import { PAGE_BREAK } from '../../shared/pdf';
import type { StudyDocument } from '../types/document';

export const WORKSPACE_STORAGE_KEY = 'study-workspace-v1';
const LEGACY_NOTES_STORAGE_KEY = 'study-notes';

export type WorkspaceLoadResult = {
  cards?: Flashcard[];
  cardWarning?: string;
  mistakes?: Mistake[];
  mistakeWarning?: string;
  plan?: StudyPlan;
  planWarning?: string;
  documents: StudyDocument[];
  notes: Record<string, string>;
  error: string;
  // 读取时存档的修订号，保存时用于发现其他标签页的并发修改。
  revision: number;
};

// 旧存档没有 revision 时视为 0；每次成功写入自增，跨标签页据此识别过期快照。
export function workspaceRevision(value: string | null): number {
  if (value === null) return 0;
  try {
    const parsed: unknown = JSON.parse(value);
    const revision = isRecord(parsed) ? parsed.revision : undefined;
    return typeof revision === 'number' && Number.isInteger(revision) && revision >= 0 ? revision : 0;
  } catch {
    // 损坏的存档按未知修订处理，交给 loadWorkspace 的保护逻辑拦截保存。
    return 0;
  }
}

// 仅在保存时调用，比较本次加载的快照是否已被其他标签页推进。
export function workspaceChangedSince(revision: number): boolean {
  return workspaceRevision(localStorage.getItem(WORKSPACE_STORAGE_KEY)) !== revision;
}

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

export function loadWorkspace(forMigration = false): WorkspaceLoadResult {
  let revision = 0;
  try {
    const savedContent = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    revision = workspaceRevision(savedContent);

    if (savedContent === null) {
      const oldResult = loadNotes();

      return {
        documents: [],
        notes: oldResult.notes,
        error: oldResult.error,
        revision,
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
        title: doc.title,
        content: doc.content,
        format:doc.format ?? 'text',
        ...(doc.format === 'pdf' ? {
          pdfLayout: layoutSchema.refine(layout => validLayout(String(doc.content), 1, layout)).safeParse(doc.pdfLayout).data,
          pdfReview: pdfReviewSchema.safeParse(doc.pdfReview).data,
          pdfVerified: Array.isArray(doc.pdfVerified) ? doc.pdfVerified.filter(Number.isInteger) : undefined,
        } : {}),

  })
);
    if (forMigration) {
      for (const [index, doc] of savedDocuments.entries()) {
        const raw = parsed.documents[index];
        if ((raw.pdfLayout !== undefined && !doc.pdfLayout) || (raw.pdfReview !== undefined && !doc.pdfReview)
          || (raw.pdfVerified !== undefined && (!doc.pdfVerified || raw.pdfVerified.length !== doc.pdfVerified.length))) {
          throw new Error('PDF 校对信息损坏');
        }
      }
    }
    const ids = savedDocuments.map((doc) => doc.id);

    if (new Set(ids).size !== ids.length) {
      throw new Error('保存的工作台数据中存在重复的文档 ID');
    }

    // 旧存档没有计划。计划损坏时仍允许打开独立的资料与笔记。
    const hasQuote = createQuoteChecker(savedDocuments);
    const rawMistakes: unknown[] = Array.isArray(parsed.mistakes) ? parsed.mistakes : [];
    const mistakes: Mistake[] = [];
    const pageCounts = new Map<string, number>();
    for (const raw of rawMistakes) {
      const entry = mistakeSchema.safeParse(raw);
      if (!entry.success) continue;
      const { documentId, page } = entry.data.question.evidence;
      if (!hasQuote(documentId, page, entry.data.question.quote)) continue;
      mistakes.push(entry.data);
    }
    const rawCards: unknown[] = Array.isArray(parsed.cards) ? parsed.cards : [];
    const cards: Flashcard[] = [];
    const cardIds = new Set<string>();
    const fronts = new Set<string>();
    for (const raw of rawCards) {
      const entry = flashcardSchema.safeParse(raw);
      if (!entry.success) continue;
      const card = entry.data;
      if (cardIds.has(card.id) || fronts.has(cardKey(card)) || !hasQuote(card.documentId, card.page, card.quote)) continue;
      cardIds.add(card.id);
      fronts.add(cardKey(card));
      cards.push(card);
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
      ...(cards.length ? { cards } : {}),
      ...(parsed.cards !== undefined && (!Array.isArray(parsed.cards) || cards.length !== rawCards.length)
        ? { cardWarning: '部分闪卡重复、格式异常或原文不匹配，已跳过。' } : {}),
      ...(mistakes.length ? { mistakes } : {}),
      ...(parsed.mistakes !== undefined && (!Array.isArray(parsed.mistakes) || mistakes.length !== rawMistakes.length)
        ? { mistakeWarning: '部分错题无法恢复，已跳过异常记录。' } : {}),
      ...(valid ? { plan: result.data } : parsed.plan === undefined ? {} :
        { planWarning: '保存的学习计划不完整，已跳过。资料与笔记仍可使用。' }),
      documents: savedDocuments,
      notes: parsed.notes as Record<string, string>,
      error: '',
      revision,
    };
  } catch (error) {
    console.error('读取工作台失败', error);

    return {
      documents: [],
      notes: {},
      error: '读取工作台失败，编辑和保存已暂停，请排查后刷新重试',
      revision,
    };
  }
}

// 写入成功后返回新的修订号；存储异常时返回 null，由调用方保留未保存状态。
export function saveWorkspace(
  documents: StudyDocument[],
  notes: Record<string, string>,
  plan?: StudyPlan,
  mistakes?: Mistake[],
  cards?: Flashcard[],
): number | null {
  const revision = workspaceRevision(localStorage.getItem(WORKSPACE_STORAGE_KEY)) + 1;
  const json = JSON.stringify({
    revision, documents, notes, plan,
    cards: cards?.length ? cards : undefined,
    mistakes: mistakes?.length ? mistakes : undefined,
  });
  try {
    localStorage.setItem(WORKSPACE_STORAGE_KEY, json);
  } catch (error) {
    console.error('保存工作台失败', error);
    return null;
  }
  return revision;
}
