import { createHash } from 'node:crypto';
import { AGENT_LIMITS, normalizeDocument, pointCount, type DocumentSnapshot, type Evidence } from '../../shared/agent.js';

export const hashDocument = (text: string) => createHash('sha256').update(text).digest('hex');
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
  for (const doc of documents) {
    if (doc.normalizedContent !== normalizeDocument(doc.normalizedContent) || hashDocument(doc.normalizedContent) !== doc.contentHash) {
      throw new ToolError('VERSION_MISMATCH', '资料版本与正文不一致，请重新发送');
    }
    let start = 0; let line = 1;
    while (start < doc.normalizedContent.length) {
      // 原文的连续分区，偏移按 UTF-16；优先在换行处切分，不裁掉空白。
      let end = start; let count = 0; let boundary = 0;
      for (const char of doc.normalizedContent.slice(start)) {
        if (count === 1200) break;
        end += char.length; count++;
        if (char === '\n' && count >= 600) boundary = end;
      }
      if (end < doc.normalizedContent.length && boundary) end = boundary;
      const text = doc.normalizedContent.slice(start, end);
      const lineEnd = line + (text.match(/\n/g)?.length ?? 0);
      if (text.trim()) {
        const chunkId = `${doc.contentHash.slice(0, 16)}:${chunks.length}:${start}`;
        chunks.push({ evidenceId: chunkId, documentId: doc.id, title: doc.title,
          contentHash: doc.contentHash, chunkId, start, end, lineStart: line, lineEnd, text });
      }
      line = lineEnd; start = end;
    }
  }
  const read = new Map<string, Evidence>();
  return {
    documents, chunks, read,
    list: () => documents.map(d => ({ id: d.id, title: Array.from(d.title).slice(0, 200).join(''), contentHash: d.contentHash, characters: pointCount(d.normalizedContent) })),
    search(query: string, ids: string[] | undefined, topK: number) {
      if (ids?.some(id => !documents.some(d => d.id === id))) throw new ToolError('OUT_OF_SCOPE', '只能检索本次选定资料');
      const lower = query.toLowerCase();
      const terms = lower.match(/[a-z0-9_]+|[\p{Script=Han}]+/gu) ?? [lower];
      const tokens = [...new Set(terms.flatMap(t => /\p{Script=Han}/u.test(t) && t.length > 2
        ? [t, ...Array.from({ length: t.length - 1 }, (_, i) => t.slice(i, i + 2))] : [t]))];
      return fitResults(chunks.filter(c => !ids || ids.includes(c.documentId)).map(c => {
        const content = c.text.toLowerCase(); const title = c.title.toLowerCase();
        const score = tokens.reduce((n, t) => n + (content.includes(t) ? t.length : 0) + (title.includes(t) ? t.length * 2 : 0), 0);
        const match = tokens.find(t => content.includes(t));
        const offset = match ? Math.max(0, content.indexOf(match) - 60) : 0;
        return { chunkId: c.chunkId, documentId: c.documentId, title: c.title,
          score, excerpt: c.text.slice(offset, offset + 280), lineStart: c.lineStart };
      }).filter(c => c.score > 0).sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId)).slice(0, topK));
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
