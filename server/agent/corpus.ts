import { versionText } from '../../shared/pdf.js';
import { createHash } from 'node:crypto';
import { AGENT_LIMITS, normalizeDocument, pointCount, type DocumentSnapshot, type Evidence } from '../../shared/agent.js';
import { createCitationCatalog } from './citationCatalog.js';
import { indexDocument } from './documentIndex.js';

export const hashDocument = (text: string) => createHash('sha256').update(text).digest('hex');
// Each Kangxi radical maps to one Han character. Excerpt offsets stay valid.
export const foldRadicals = (text: string) => text.replace(/[\u2f00-\u2fd5]/gu, char => char.normalize('NFKC'));
export class ToolError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
function fitResults<T>(results: T[]): T[] {
  const kept = [...results];
  while (kept.length && pointCount(JSON.stringify(kept)) > AGENT_LIMITS.toolResultPoints) kept.pop();
  return kept;
}
export function createCorpus(documents: DocumentSnapshot[]) {
  const chunks: Evidence[] = [];
  const sections: { sectionId: string; documentId: string; title: string; level: number; parentId: string | null;
    start: number; end: number; lineStart: number; lineEnd: number; chunkIds: string[] }[] = [];
  const metadata = new Map<string, { sectionId: string; sectionTitle: string; code: boolean; partialCode: boolean }>();
  for (const doc of documents) {
    if (doc.normalizedContent !== normalizeDocument(doc.normalizedContent) || hashDocument(versionText(doc.normalizedContent, doc.firstPage)) !== doc.contentHash) {
      throw new ToolError('VERSION_MISMATCH', '资料版本与正文不一致，请重新发送');
    }
    const index = indexDocument(doc);
    const prefix = `${doc.contentHash.slice(0, 16)}:${hashDocument(doc.id).slice(0, 12)}`;
    const newlines = [...doc.normalizedContent.matchAll(/\n/g)].map(m => m.index);
    const lineAt = (position: number) => {
      let lo = 0; let hi = newlines.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (newlines[mid] < position) lo = mid + 1; else hi = mid; }
      return lo + 1;
    };
    const indexed = index.sections.map((s, i) => ({ ...s, sectionId: `${prefix}:s${i}`, documentId: doc.id,
      parentId: s.parent === null ? null : `${prefix}:s${s.parent}`, lineStart: lineAt(s.start), lineEnd: lineAt(s.end), chunkIds: [] as string[] }));
    sections.push(...indexed);
    for (const range of index.ranges) {
      const { start, end } = range;
      const text = doc.normalizedContent.slice(start, end);
      if (text.trim()) {
        const chunkId = `${doc.contentHash.slice(0, 16)}:${chunks.length}:${start}`;
        chunks.push({
          ...(doc.format === 'pdf' ? { page: doc.firstPage! + range.section } : {}),
          evidenceId: chunkId, documentId: doc.id, title: doc.title,
          contentHash: doc.contentHash, chunkId, start, end, lineStart: lineAt(start), lineEnd: lineAt(end), text });
        const section = indexed[range.section]; section.chunkIds.push(chunkId);
        metadata.set(chunkId, { sectionId: section.sectionId, sectionTitle: Array.from(section.title).slice(0, 120).join(''), code: range.code, partialCode: range.partialCode });
      }
    }
  }
  const read = new Map<string, Evidence>();
  return {
    documents, chunks, read, citations: createCitationCatalog(),
    list: () => documents.map(d => ({ id: d.id, title: Array.from(d.title).slice(0, 200).join(''), contentHash: d.contentHash, characters: pointCount(d.normalizedContent),
      ...(d.format === 'pdf' ? { firstPage: d.firstPage, format: 'pdf' } : {}) })),
    outline(documentId: string, cursor = 0) {
      if (!documents.some(d => d.id === documentId)) throw new ToolError('OUT_OF_SCOPE', '只能查看本次选定资料');
      const all = sections.filter(s => s.documentId === documentId);
      if (cursor >= all.length && cursor !== 0) throw new ToolError('INVALID_CURSOR', '目录位置无效');
      const items = all.slice(cursor, cursor + 12).map(s => ({ sectionId: s.sectionId, title: Array.from(s.title).slice(0, 120).join(''),
        level: s.level, parentId: s.parentId, lineStart: s.lineStart, lineEnd: s.lineEnd, chunkCount: s.chunkIds.length }));
      while (items.length && pointCount(JSON.stringify({ items, nextCursor: cursor + items.length, total: all.length })) > AGENT_LIMITS.toolResultPoints) items.pop();
      return { items, nextCursor: cursor + items.length < all.length ? cursor + items.length : null, total: all.length };
    },
    section(sectionId: string, cursor = 0) {
      const section = sections.find(s => s.sectionId === sectionId);
      if (!section) throw new ToolError('OUT_OF_SCOPE', '章节不存在或不属于本次资料版本');
      if (cursor >= section.chunkIds.length && cursor !== 0) throw new ToolError('INVALID_CURSOR', '章节位置无效');
      const passages = section.chunkIds.slice(cursor, cursor + 3).map(id => ({ ...chunks.find(c => c.chunkId === id)!, ...metadata.get(id)! }));
      const result = () => ({ sectionId, passages, nextCursor: cursor + passages.length < section.chunkIds.length ? cursor + passages.length : null });
      while (passages.length && pointCount(JSON.stringify(result())) > AGENT_LIMITS.toolResultPoints) passages.pop();
      if (!passages.length && section.chunkIds.length) throw new ToolError('RESULT_TOO_LARGE', '章节结果过长，请按片段读取');
      passages.forEach(p => read.set(p.evidenceId, chunks.find(c => c.chunkId === p.chunkId)!));
      return result();
    },
    search(query: string, ids: string[] | undefined, topK: number) {
      if (ids?.some(id => !documents.some(d => d.id === id))) throw new ToolError('OUT_OF_SCOPE', '只能检索本次选定资料');
      // PDF extraction can use compatibility glyphs like ⼈ for 人. Keep original citations intact.
      const lower = foldRadicals(query).toLowerCase();
      const terms = lower.match(/[a-z0-9_]+|[\p{Script=Han}]+/gu) ?? [lower];
      const tokens = [...new Set(terms.flatMap(t => /\p{Script=Han}/u.test(t) && t.length > 2
        ? [t, ...Array.from({ length: t.length - 1 }, (_, i) => t.slice(i, i + 2))] : [t]))];
      return fitResults(chunks.filter(c => !ids || ids.includes(c.documentId)).map(c => {
        const content = foldRadicals(c.text).toLowerCase();
        const title = foldRadicals(metadata.get(c.chunkId)!.sectionTitle).toLowerCase();
        const score = tokens.reduce((n, t) => n + (content.includes(t) ? t.length : 0) + (title.includes(t) ? t.length * 2 : 0), 0);
        const match = tokens.find(t => content.includes(t));
        const offset = match ? Math.max(0, content.indexOf(match) - 60) : 0;
        return { chunkId: c.chunkId, documentId: c.documentId, title: c.title,
          score, excerpt: c.text.slice(offset, offset + 280), lineStart: c.lineStart, start: c.start, ...metadata.get(c.chunkId)! };
      }).filter(c => c.score > 0).sort((a, b) => b.score - a.score || documents.findIndex(d => d.id === a.documentId) - documents.findIndex(d => d.id === b.documentId) || a.start - b.start).slice(0, topK));
    },
    passage(chunkId: string, neighbors: number) {
      const index = chunks.findIndex(c => c.chunkId === chunkId);
      if (index < 0) throw new ToolError('NOT_FOUND', '片段不存在或不属于本次资料');
      const center = chunks[index];
      const adjacent = chunks.slice(Math.max(0, index - neighbors), index + neighbors + 1).filter(c => c.documentId === center.documentId && c !== center);
      const found = fitResults([center, ...adjacent]);
      found.forEach(c => read.set(c.evidenceId, c));
      return found;
    },
  };
}
export type Corpus = ReturnType<typeof createCorpus>;
