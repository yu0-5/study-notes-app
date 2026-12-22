import { z } from 'zod';
import { cardKey, flashcardSchema } from './cards.js';
import { mistakeSchema } from './quiz.js';
import { planSchema } from './plan.js';
import { layoutSchema, validLayout } from './blocks.js';
import { PAGE_BREAK, PDF_MAX_PAGES } from './pdf.js';
import { pdfReviewSchema } from './pdfReview.js';
import { normalizeDocument } from './agent.js';

const id = z.string().min(1).max(200).refine(value => !(value in Object.prototype) && !/[\0/\\]/.test(value));
const material = z.strictObject({
  id, title: z.string().max(500), format: z.enum(['pdf','text','markdown']), content: z.string().max(8_000_000),
  pdfLayout: layoutSchema.optional(), pdfReview: pdfReviewSchema.optional(),
  pdfVerified: z.array(z.int().positive().max(PDF_MAX_PAGES)).optional(),
}).refine(d => !d.pdfLayout || (d.format === 'pdf' && validLayout(d.content, 1, d.pdfLayout)));

export const workspaceSchema = z.strictObject({
  revision: z.int().nonnegative().max(2147483646),
  documents: z.array(material).max(1000),
  notes: z.record(id, z.string().max(1_000_000)),
  cards: z.array(flashcardSchema).max(10000).default([]),
  mistakes: z.array(mistakeSchema).max(10000).default([]),
  plan: planSchema.optional(),
  uploads: z.record(id, z.uuid()).default({}),
}).superRefine((w, ctx) => {
  const docs = new Map(w.documents.map(d => [d.id, d]));
  const pages = new Map(w.documents.map(d => [d.id, normalizeDocument(d.content).split(PAGE_BREAK)]));
  function validSource(docId: string, page: number | undefined, quote: string) {
    return (docs.get(docId)?.format === 'pdf') === (page !== undefined)
      && pages.get(docId)?.[(page ?? 1) - 1]?.includes(quote);
  }
  if (docs.size !== w.documents.length || Object.keys(w.notes).some(k => !docs.has(k))
    || Object.keys(w.uploads).some(k => docs.get(k)?.format !== 'pdf')
    || new Set(w.cards.map(c => c.id)).size !== w.cards.length || new Set(w.cards.map(cardKey)).size !== w.cards.length
    || w.cards.some(c => !validSource(c.documentId, c.page, c.quote))
    || w.mistakes.some(({question:q}) => !validSource(q.evidence.documentId, q.evidence.page, q.quote))
    || w.plan?.units.some(u => !docs.has(u.documentId) || (docs.get(u.documentId)?.format === 'pdf'
      ? !u.pages || u.pages.to > pages.get(u.documentId)!.length : Boolean(u.pages)))) {
    ctx.addIssue({ code: 'custom', message: '资料重复或引用失效，请检查笔记、闪卡、计划和错题的来源' });
  }
});
export type WorkspaceData = z.infer<typeof workspaceSchema>;
export type PublicUser = { id: string; email: string };
export type HistoryItem = {
  id: string; documentId: string; kind: 'report' | 'lesson'; goal: string; title: string; updatedAt: string;
};

export const notePatch = z.strictObject({
  revision: z.int().nonnegative().max(2147483646),
  notes: z.record(id, z.string().max(1_000_000)).refine(value => {
    const size = Object.keys(value).length;
    return size > 0 && size <= 1000;
  }),
});
