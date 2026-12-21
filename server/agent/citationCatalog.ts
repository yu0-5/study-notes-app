import type { Evidence } from '../../shared/agent.js';

// 保留原始空格、PDF 字形和 LaTeX。按码点切分，在 300 字上限内优先选句末。
function splitQuotes(text: string) {
  const chars = Array.from(text);
  const quotes: string[] = [];
  for (let start = 0; start < chars.length;) {
    let end = Math.min(start + 300, chars.length);
    if (end < chars.length) {
      for (let i = end; i > start + 150; i--) {
        if (/[。！？\n]/u.test(chars[i - 1])) { end = i; break; }
      }
    }
    const quote = chars.slice(start, end).join('');
    if (quote.trim()) quotes.push(quote);
    start = end;
  }
  return quotes;
}

// 每次研读单独建表。只有实际交给模型的正文产生编号，重复读取沿用已有编号。
export function createCitationCatalog() {
  const byEvidence = new Map<string, Record<string, string>>();
  const byRef = new Map<string, { evidenceId: string; quote: string }>();
  function present(evidence: Evidence & { code?: boolean; partialCode?: boolean }) {
    const { evidenceId, documentId, page, lineStart, lineEnd, code, partialCode } = evidence;
    let quotes = byEvidence.get(evidenceId);
    if (!quotes) {
      const number = byEvidence.size + 1;
      quotes = {};
      for (const [index, quote] of splitQuotes(evidence.text).entries()) {
        const ref = 'R' + number + '.' + (index + 1);
        quotes[ref] = quote;
        byRef.set(ref, { evidenceId, quote });
      }
      byEvidence.set(evidenceId, quotes);
    }
    return { evidenceId, documentId, blockId: evidence.blockId, blockType: evidence.blockType, page, lineStart, lineEnd, code, partialCode, quotes };
  }
  return {
    present,
    get: (ref: string) => byRef.get(ref),
    available: () => Array.from(byRef.keys()),
  };
}
