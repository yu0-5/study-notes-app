import { blockType, layoutSchema, validLayout, pageBlocks } from './blocks.js';
import { PAGE_BREAK, PDF_MAX_PAGES } from './pdf.js';
import { planSchema, progressSchema, metricsSchema } from './studyPlan.js';
import { z } from 'zod';

export const AGENT_LIMITS = { documents: 5, source: 50000, goal: 4000, bodyBytes: 512 * 1024,
  rounds: 6, calls: 12, callsPerRound: 4, totalMs: 180000, modelMs: 60000,
  outputTokens: 12000, contextBytes: 180000, toolResultPoints: 4000 } as const;
export const normalizeDocument = (text: string) => text.replace(/\r\n?/g, '\n');
export const pointCount = (text: string) => Array.from(text).length;
const text = (max: number) => z.string().refine(s => s.trim().length > 0, '内容不能为空')
  .refine(s => pointCount(s) <= max, `内容不能超过 ${max} 个字符`);
export const snapshotSchema = z.object({ id: text(200), title: text(500), format: z.enum(['text', 'markdown', 'pdf']),
  layout: layoutSchema.optional(), focusBlock: z.string().regex(/^p[0-9]+-[0-9]+$/).optional(),
  firstPage: z.number().int().min(1).max(PDF_MAX_PAGES).optional(),
  normalizedContent: text(AGENT_LIMITS.source), contentHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
  .refine(d => d.format === 'pdf'
    ? d.firstPage !== undefined && d.firstPage + d.normalizedContent.split(PAGE_BREAK).length - 1 <= PDF_MAX_PAGES
    : d.firstPage === undefined, 'PDF 页码范围无效')
  .refine(d => !d.layout || (d.format === 'pdf' && validLayout(d.normalizedContent, d.firstPage!, d.layout)), '内容块范围或批注关联无效')
  .refine(d => {
    if (!d.focusBlock) return true;
    const page = Number(d.focusBlock.split('-')[0].slice(1));
    const source = d.format === 'pdf' ? d.normalizedContent.split(PAGE_BREAK)[page - d.firstPage!]
      : page === 1 ? d.normalizedContent : undefined;
    return source !== undefined && pageBlocks(source, page, d.layout?.[page]).some(b => b.id === d.focusBlock);
  }, '指定内容块不存在')
  .refine(d => d.normalizedContent === normalizeDocument(d.normalizedContent), '原文换行尚未规范化');
export const agentRequestSchema = z.object({ requestId: z.uuid(), taskType: z.literal('study_materials'),
  goal: text(AGENT_LIMITS.goal), primaryDocumentId: text(200),
  documents: z.array(snapshotSchema).min(1).max(AGENT_LIMITS.documents),
  resumeChunks: z.array(text(220)).min(1).max(5).optional(),
  history: z.array(z.object({ question: text(4000), answer: text(12000) }).strict()).max(2).default([]),
}).strict().refine(r => new Set(r.documents.map(d => d.id)).size === r.documents.length, '资料 ID 重复')
  .refine(r => r.documents.some(d => d.id === r.primaryDocumentId), '主资料不在本次范围中')
  .refine(r => r.documents.reduce((n, d) => n + pointCount(d.normalizedContent), 0) <= AGENT_LIMITS.source, '本次资料合计不能超过 50000 个字符')
  .refine(r => r.history.reduce((n, h) => n + pointCount(h.question) + pointCount(h.answer), 0) <= 12000, '历史合计不能超过 12000 个字符');
export type DocumentSnapshot = z.infer<typeof snapshotSchema>;
export type AgentRunRequest = z.infer<typeof agentRequestSchema>;

export const evidenceSchema = z.object({ evidenceId: text(220), documentId: text(200), title: text(500),
  blockType: blockType.optional(), blockId: text(80).optional(),
  pageOffset: z.number().int().nonnegative().optional(),
  page: z.number().int().min(1).max(PDF_MAX_PAGES).optional(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/), chunkId: text(220), start: z.number().int().nonnegative(),
  end: z.number().int().positive(), lineStart: z.number().int().positive(), lineEnd: z.number().int().positive(),
  text: text(1200) }).strict().refine(e => e.end - e.start === e.text.length && e.lineEnd >= e.lineStart)
  .refine(e => (e.pageOffset === undefined || (e.page !== undefined && e.pageOffset <= e.start))
    && (e.blockId === undefined ? e.blockType === undefined
      : !!e.blockType && /^p[1-9]\d*-\d+$/.test(e.blockId) && e.blockId.startsWith('p' + (e.page ?? 1) + '-')));
export type Evidence = z.infer<typeof evidenceSchema>;
export const citationInput = z.object({ evidenceId: text(220), quote: text(300) }).strict();
export function reportSchemaFor<C extends z.ZodType>(citation: C) {
  return z.object({ title: text(160), sections: z.array(z.object({
    id: text(80), title: text(160), markdown: text(4000), basis: z.enum(['source', 'supplement']),
    citations: z.array(citation).max(3),
}).strict().refine(s => s.basis !== 'source' || s.citations.length > 0, '原文结论必须附引用')).min(1).max(8),
  limitations: z.array(text(500)).max(6),
}).strict().refine(r => new Set(r.sections.map(s => s.id)).size === r.sections.length, '章节 ID 重复')
  .refine(r => r.sections.reduce((n, s) => n + pointCount(s.markdown), 0) <= 20000, '讲解超过长度限制');
}
export const reportInputSchema = reportSchemaFor(citationInput);
export type ReportInput = z.infer<typeof reportInputSchema>;
export const reportSchema = z.object({ title: text(160), sections: z.array(z.object({ id: text(80), title: text(160),
  markdown: text(4000), basis: z.enum(['source', 'supplement']),
  citations: z.array(citationInput.extend({ evidence: evidenceSchema })).max(3),
}).strict()).min(1).max(8), limitations: z.array(text(500)).max(6) }).strict();
export type StudyReport = z.infer<typeof reportSchema>;

const progress = z.object({ stepId: text(220), label: text(200), round: z.number().int().positive() }).strict();
const failure = z.object({ code: text(80), message: text(1000) }).strict();
export const agentPayloadSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('run_started'), payload: z.object({ primaryDocumentId: text(200) }).strict() }),
  z.object({ type: z.literal('study_plan'), payload: planSchema }),
  z.object({ type: z.literal('study_progress'), payload: progressSchema }),
  z.object({ type: z.literal('run_metrics'), payload: metricsSchema }),
  z.object({ type: z.literal('run_budget_exhausted'), payload: failure.extend({ partial: reportSchema.optional(), passages: z.array(evidenceSchema).max(5).optional() }) }),
  ...(['model_started', 'model_finished', 'tool_started', 'tool_finished'] as const).map(type => z.object({ type: z.literal(type), payload: progress })),
  z.object({ type: z.literal('tool_failed'), payload: progress.extend({ message: text(1000) }) }),
  z.object({ type: z.literal('report_ready'), payload: reportSchema }),
  z.object({ type: z.literal('run_completed'), payload: z.object({ model: text(100), rounds: z.number().int().positive(),
    calls: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative().nullable() }).strict() }),
  ...(['run_failed', 'run_cancelled'] as const).map(type => z.object({ type: z.literal(type), payload: failure })),
]);
export type AgentPayload = z.infer<typeof agentPayloadSchema>;
export const agentEventSchema = z.object({ protocolVersion: z.literal(1), requestId: z.uuid(), runId: z.uuid(),
  seq: z.number().int().positive(), timestamp: z.iso.datetime(), data: agentPayloadSchema }).strict();
export type AgentEvent = z.infer<typeof agentEventSchema>;
export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'budget_exhausted';
export const reportMarkdown = (r: StudyReport) => [`# ${r.title}`, ...r.sections.map(s =>
  `## ${s.title}${s.basis === 'supplement' ? '（AI 补充）' : ''}\n\n${s.markdown}`),
  ...(r.limitations.length ? [`## 资料边界\n\n${r.limitations.join('\n\n')}`] : [])].join('\n\n');
