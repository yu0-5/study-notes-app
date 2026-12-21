import { pageAt } from '../../shared/pdf.js';
import { pageBlocks } from '../../shared/blocks.js';
import type { AgentRunRequest, Evidence } from '../../shared/agent.js';

export function verifyEvidence(input: AgentRunRequest, e: Evidence) {
  const doc = input.documents.find(d => d.id === e.documentId);
  const error = new Error('引用与本次原文不一致');
  if (!doc || doc.contentHash !== e.contentHash || doc.normalizedContent.slice(e.start, e.end) !== e.text) throw error;
  const pdf = doc.format === 'pdf';
  const page = pdf ? pageAt(doc.normalizedContent, doc.firstPage!, e.start, e.end) : undefined;
  const base = pdf ? doc.normalizedContent.lastIndexOf('\f', e.start) + 1 : 0;
  if (page !== e.page || (e.pageOffset !== undefined && e.pageOffset !== e.start - base)) throw error;
  if (e.blockId) {
    const source = pdf ? doc.normalizedContent.split('\f')[page! - doc.firstPage!] : doc.normalizedContent;
    const block = pageBlocks(source, page ?? 1, doc.layout?.[page ?? 1]).find(b => b.id === e.blockId);
    if (!block || block.type !== e.blockType || e.start < base + block.start || e.end > base + block.end) throw error;
  }
}
