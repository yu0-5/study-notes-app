import { z } from 'zod';
import { PAGE_BREAK, PDF_MAX_PAGES } from '../../shared/pdf.js';
import { reviewText, transcriptionSchema, pageTextLimit } from '../../shared/vision.js';
import type { StudyDocument } from '../types/document.js';

export const pdfReviewSchema = z.record(z.string().regex(/^[1-9]\d{0,2}$/), z.object({
  text: z.string().max(pageTextLimit).refine(s => !/[\0\f]/.test(s)),
  blocks: z.array(transcriptionSchema.shape.blocks.element.extend({
    text: z.string().max(pageTextLimit).refine(s => !/[\0\f]/.test(s)),
  })).max(300).optional(),
  uncertain: z.array(z.string().max(300)).max(30),
}));
export type PdfReview = z.infer<typeof pdfReviewSchema>;
export type PdfUpdate =
  | { type: 'stage'; page: number; draft: PdfReview[number] }
  | { type: 'discard'; page: number }
  | { type: 'confirm'; page: number; text: string };

// 原始文字层保持不变。混合页只追加用户核对过的内容，旧引用仍能在原页找到。
export function updatePdfPage(doc: StudyDocument, update: PdfUpdate): StudyDocument {
  const pages = doc.content.split(PAGE_BREAK);
  const n = update.page;
  if (doc.format !== 'pdf' || !Number.isInteger(n) || n < 1 || n > Math.min(PDF_MAX_PAGES, pages.length)) return doc;
  const drafts = { ...doc.pdfReview };
  if (update.type === 'stage') {
    drafts[n] = update.draft;
    return { ...doc, pdfReview: drafts };
  }
  const blocks = drafts[n]?.blocks;
  delete drafts[n];
  const pdfReview = Object.keys(drafts).length ? drafts : undefined;
  if (update.type === 'discard') return { ...doc, pdfReview };
  const text = update.text.replace(/\r\n?/g, '\n').trim();
  if (!text || text.length > pageTextLimit || /[\0\f]/.test(update.text)) return doc;
  const original = pages[n - 1];
  pages[n - 1] = original ? original + '\n\n' + text : text;
  const content = pages.join(PAGE_BREAK);
  if (content.length - pages.length + 1 > 1_000_000) return doc;
  let pdfLayout = doc.pdfLayout;
  if (blocks?.length && reviewText({ blocks, uncertain: [] }).trim() === text) {
    const entries = [...(pdfLayout?.[n] ?? [])];
    const parts = blocks.map(b => reviewText({ blocks: [b], uncertain: [] }));
    const base = original ? original.length + 2 : 0;
    let cursor = base - (parts[0].length - parts[0].trimStart().length);
    const starts = parts.map(s => {
      const start = cursor + s.length - s.trimStart().length;
      cursor += s.length + 2;
      return start;
    });
    blocks.forEach(({ type, region, target }, i) => {
      if (parts[i].trim()) entries.push({ start: starts[i], end: starts[i] + parts[i].trim().length, type, region,
        target: type === 'annotation' && target !== undefined && target !== i ? starts[target] : undefined });
    });
    pdfLayout = { ...pdfLayout, [n]: entries };
  }
  return { ...doc, content, pdfLayout, pdfReview, pdfVerified: [...new Set([...(doc.pdfVerified ?? []), n])] };
}
