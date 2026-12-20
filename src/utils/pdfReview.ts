import { z } from 'zod';
import { PAGE_BREAK, PDF_MAX_PAGES } from '../../shared/pdf.js';
import { pageTextLimit } from '../../shared/vision.js';
import type { StudyDocument } from '../types/document.js';

export const pdfReviewSchema = z.record(z.string().regex(/^[1-9]\d{0,2}$/), z.object({
  text: z.string().max(pageTextLimit).refine(s => !/[\0\f]/.test(s)),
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
  delete drafts[n];
  const pdfReview = Object.keys(drafts).length ? drafts : undefined;
  if (update.type === 'discard') return { ...doc, pdfReview };
  const text = update.text.replace(/\r\n?/g, '\n').trim();
  if (!text || text.length > pageTextLimit || /[\0\f]/.test(update.text)) return doc;
  const original = pages[n - 1];
  pages[n - 1] = original ? original + '\n\n' + text : text;
  const content = pages.join(PAGE_BREAK);
  if (content.length - pages.length + 1 > 1_000_000) return doc;
  return { ...doc, content, pdfReview, pdfVerified: [...new Set([...(doc.pdfVerified ?? []), n])] };
}
