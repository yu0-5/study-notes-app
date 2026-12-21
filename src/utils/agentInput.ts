import { AGENT_LIMITS, agentRequestSchema, normalizeDocument, reportMarkdown, type AgentRunRequest, type StudyReport } from '../../shared/agent.js';
import { PAGE_BREAK, versionText } from '../../shared/pdf.js';
import type { StudyDocument } from '../types/document.js';

export type PageRange = { from: number; to: number };
export type ScopedDocument = StudyDocument & { focusBlock?: string; firstPage?: number; pageCount?: number };

export function scopePdf(doc: StudyDocument, range?: PageRange): ScopedDocument {
  if (doc.format !== 'pdf') return doc;
  const pages = doc.content.split(PAGE_BREAK);
  const { from, to } = range ?? { from: 1, to: pages.length };
  const valid = Number.isInteger(from) && Number.isInteger(to) && from >= 1 && from <= to && to <= pages.length;
  const pdfLayout = doc.pdfLayout && Object.fromEntries(Object.entries(doc.pdfLayout)
    .filter(([n]) => valid && Number(n) >= from && Number(n) <= to));
  return { id: doc.id, title: doc.title, format: doc.format, pdfLayout, pageCount: pages.length, firstPage: valid ? from : 0,
    content: valid ? pages.slice(from - 1, to).join(PAGE_BREAK) : '' };
}

export function coverageWarning(documents: ScopedDocument[]): string {
  const gaps = documents.flatMap(doc => {
    if (doc.format !== 'pdf' || !doc.content.trim()) return [];
    const missing = doc.content.split(PAGE_BREAK).flatMap((text, i) => text.trim() ? [] : [i + (doc.firstPage ?? 1)]);
    return missing.length ? [doc.title + ' 第 ' + missing.slice(0, 5).join('、') +
      (missing.length > 5 ? ' 等 ' + missing.length : '') + ' 页'] : [];
  });
  return gaps.length ? gaps.join('，') + ' 没有可用文字，本次将跳过。' : '';
}

export function agentScopeError(documents: ScopedDocument[]): string {
  if (!documents.length) return '请选择或上传学习资料';
  if (documents.length > AGENT_LIMITS.documents) return '一次最多选择 5 份资料';
  if (documents.some(d => d.firstPage === 0)) return '请在“本次研读”中填写有效的 PDF 起止页码';
  if (documents.some(d => d.format === 'pdf' && !d.content.trim())) return '所选 PDF 页没有可提取文字，请在阅读器中识别并确认文字，或更换页码';
  if (documents.some(d => !d.content.trim())) return '所选资料中有空白正文';
  const count = documents.reduce((n, d) => n + Array.from(normalizeDocument(d.content)).length, 0);
  if (count > AGENT_LIMITS.source && documents.some(d => d.format === 'pdf')) {
    return '资料超过 50000 个字符，请展开“本次研读”缩小 PDF 页码范围';
  }
  return count > AGENT_LIMITS.source ? '本次资料合计超过 50000 个字符，请减少资料或精简内容' : '';
}
export async function createAgentInput(primaryDocumentId: string, documents: ScopedDocument[], goal: string,
  previous: { goal: string; report: StudyReport }[]): Promise<AgentRunRequest> {
  const error = agentScopeError(documents); if (error) throw new Error(error);
  const history: AgentRunRequest['history'] = [];
  let remaining = 12000;
  for (const entry of previous.slice(-2).reverse()) {
    const question = entry.goal; const points = Array.from(reportMarkdown(entry.report));
    const available = remaining - Array.from(question).length;
    if (available < 256) break;
    const answer = points.length <= available ? points.join('') : points.slice(0, available - 24).join('') + '\n[历史讲解后文已省略]';
    history.unshift({ question, answer }); remaining -= Array.from(question + answer).length;
  }
  const input = agentRequestSchema.parse({ requestId: crypto.randomUUID(), taskType: 'study_materials', goal: goal.trim(), primaryDocumentId, history,
    documents: await Promise.all(documents.map(async d => {
      const normalizedContent = normalizeDocument(d.content);
      const firstPage = d.format === 'pdf' ? d.firstPage ?? 1 : undefined;
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(versionText(normalizedContent, firstPage)));
      const contentHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      return { ...(d.focusBlock ? { focusBlock: d.focusBlock } : {}), ...(d.pdfLayout ? { layout: d.pdfLayout } : {}), id: d.id, title: d.title, format: d.format, normalizedContent, contentHash, ...(firstPage ? { firstPage } : {}) };
    })) });
  if (new TextEncoder().encode(JSON.stringify(input)).byteLength > AGENT_LIMITS.bodyBytes) throw new Error('请求超过 512 KiB，请减少本次资料');
  return input;
}
