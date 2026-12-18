import { normalizeDocument } from '../../shared/agent';
import { PAGE_BREAK } from '../../shared/pdf';
import type { StudyDocument } from '../types/document';

export function sourcePages(doc: StudyDocument) {
  const text = normalizeDocument(doc.content);
  return doc.format === 'pdf' ? text.split(PAGE_BREAK) : [text];
}

// 在同一轮恢复中只拆分一次 PDF，避免每道题都重新处理整份资料。
export function createQuoteChecker(documents: StudyDocument[]) {
  const docs = new Map(documents.map(doc => [doc.id, doc]));
  const cache = new Map<string, string[]>();
  return (id: string, page: number | undefined, quote: string) => {
    const doc = docs.get(id);
    if (!doc || (doc.format === 'pdf') !== (page !== undefined) || !quote.trim()) return false;
    const pages = cache.get(id) ?? sourcePages(doc);
    cache.set(id, pages);
    return pages[(page ?? 1) - 1]?.includes(quote) ?? false;
  };
}
