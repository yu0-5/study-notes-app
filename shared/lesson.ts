import { z } from 'zod';
import { citationInput, evidenceSchema } from './agent.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);
const point = z.number().finite().min(8).max(92);
export const boardItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('formula'), id, label: text(80), latex: text(700) }).strict(),
  z.object({ kind: z.literal('derivation'), id, label: text(80),
    steps: z.array(z.object({ latex: text(700), reason: text(150) }).strict()).min(1).max(5) }).strict(),
  z.object({ kind: z.literal('table'), id, label: text(80),
    headers: z.array(text(80)).min(2).max(6), rows: z.array(z.array(text(180)).min(2).max(6)).min(1).max(8)
  }).strict().refine(item => item.rows.every(row => row.length === item.headers.length), '表格列数不一致'),
  z.object({ kind: z.literal('highlight'), id, label: text(80), quote: text(300) }).strict(),
  z.object({ kind: z.literal('note'), id, label: text(160) }).strict(),
  z.object({ kind: z.literal('relations'), id, label: text(80),
    nodes: z.array(z.object({ id, label: text(40), x: point, y: point }).strict()).min(2).max(6),
    edges: z.array(z.object({ from: id, to: id }).strict()).min(1).max(9),
  }).strict().refine(item => {
    const ids = new Set(item.nodes.map(node => node.id));
    return ids.size === item.nodes.length
      && item.edges.every(edge => edge.from !== edge.to && ids.has(edge.from) && ids.has(edge.to));
  }, '关系图节点重复或连线指向无效节点'),
]);
const board = z.array(boardItem).max(3).refine(items => new Set(items.map(item => item.id)).size === items.length);
const question = z.object({ prompt: text(220), criterion: text(400) }).strict();

// 模型选编号，课堂状态和浏览器保留核验过的原文。两者共用讲稿、板书和判分约束。
export function lessonSchemas<C extends z.ZodType>(citation: C) {
  const replySchema = z.object({ title: text(80), narration: text(440), board, citations: z.array(citation).max(3) }).strict();
  const planSchema = z.object({
    title: text(100),
    segments: z.array(replySchema.extend({ citations: z.array(citation).min(1).max(3) })).min(3).max(5)
      .refine(segments => segments.every(segment => segment.board.length > 0)
        && segments.some(segment => segment.board.some(item => item.kind !== 'note')), '每段都要有板书，全课至少一种图、公式、推导、表格或原文标注'),
    check: question,
    limitations: z.array(text(240)).max(4),
  }).strict();
  const gradeSchema = z.object({
    verdict: z.enum(['understood', 'needs_practice', 'uncertain']),
    feedback: replySchema,
    nextCheck: question.nullable(),
  }).strict().refine(grade => grade.verdict === 'understood' || grade.nextCheck !== null, '需要补讲时须提供新的检查题');
  return { planSchema, replySchema, gradeSchema };
}
export const { planSchema, replySchema, gradeSchema } = lessonSchemas(citationInput);
export type Plan = z.infer<typeof planSchema>;
export type LessonReply = z.infer<typeof replySchema>;
export type LessonGrade = z.infer<typeof gradeSchema>;
export type BoardItem = z.infer<typeof boardItem>;

export const cueSchema = replySchema.extend({
  id,
  kind: z.enum(['main', 'reply', 'question', 'feedback']),
  speechParts: z.array(text(440)).min(1).max(8).optional(),
  citations: z.array(citationInput.extend({ evidence: evidenceSchema })).max(3),
}).refine(cue => !cue.speechParts || cue.speechParts.join('') === cue.narration, '口述分句与讲稿不一致')
  .refine(cue => cue.board.every(item => item.kind !== 'highlight' ||
  cue.citations.some(c => c.quote.includes(item.quote))), '高亮必须来自本段引文');
export type LessonCue = z.infer<typeof cueSchema>;

export const lessonSnapshotSchema = z.object({
  realtime: z.literal(true).optional(),
  lessonId: z.uuid(),
  title: text(100),
  phase: z.enum(['presenting', 'listening', 'explaining', 'checking', 'completed', 'stopped']),
  turn: z.number().int().positive(),
  revision: z.number().int().positive(),
  step: z.number().int().nonnegative(),
  total: z.number().int().positive(),
  cue: cueSchema.nullable(),
  question: text(220).nullable(),
  lastPlayedId: id.nullable(),
  limitations: z.array(text(240)).max(6),
  outcome: z.enum(['understood', 'needs_practice', 'skipped']).nullable(),
  latestAnswer: z.object({ text: text(1200), verdict: gradeSchema.shape.verdict }).nullable(),
  voice: z.enum(['live', 'windows', 'demo', 'unavailable']),
}).strict();
export type LessonSnapshot = z.infer<typeof lessonSnapshotSchema>;

export const lessonActionSchema = z.object({
  actionId: z.uuid(),
  turn: z.number().int().positive(),
  cueId: id.nullable(),
  action: z.discriminatedUnion('type', [
    z.object({ type: z.enum(['played', 'resume', 'skip', 'stop']) }).strict(),
    z.object({ type: z.literal('interrupt'), preview: z.object({
      actionId: z.uuid(), index: z.number().int().min(0).max(2),
    }).strict().optional() }).strict(),
    z.object({ type: z.literal('ask'), text: text(1200) }).strict(),
    z.object({ type: z.literal('answer'), text: text(1200) }).strict(),
  ]),
}).strict();
export type LessonAction = z.infer<typeof lessonActionSchema>;
