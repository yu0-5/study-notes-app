import { z } from 'zod';
import type { AgentRunRequest } from './agent.js';

const profiles = {
  lookup: { label: '定点查找', rounds: 4, calls: 8, outputTokens: 6000, totalMs: 90000, reserve: 1 },
  explain: { label: '知识点讲解', rounds: 8, calls: 16, outputTokens: 12000, totalMs: 180000, reserve: 2 },
  deep: { label: '系统研读', rounds: 12, calls: 30, outputTokens: 24000, totalMs: 300000, reserve: 2 },
  compare: { label: '多资料研读', rounds: 16, calls: 40, outputTokens: 32000, totalMs: 420000, reserve: 3 },
};

// Only the goal and the actual selection determine the budget. The server never accepts client limits.
export function studyPlan({ goal, documents }: Pick<AgentRunRequest, 'goal' | 'documents'>) {
  const kind = documents.length > 1 ? 'compare'
    : /全文|整[篇本份体章]|系统[地性]?研读|逐[页节章段]|全面|深入研读|详细梳理|知识框架|全篇|导学/.test(goal) ? 'deep'
    : /解释|讲解|为什么|原理|如何|怎么|推导|分析|举例|区别|不懂|理解/.test(goal) ? 'explain'
    : /多少|哪[个里页一天]|几[个分天页次]|何时|查找|定位|编号|简短回答|只回答|是什么/.test(goal) ? 'lookup' : 'explain';
  return { kind, ...profiles[kind] } as const;
}

const count = z.number().int().nonnegative();
export const planSchema = z.object({
  kind: z.enum(['lookup', 'explain', 'deep', 'compare']), label: z.string(),
  rounds: count, calls: count, outputTokens: count, totalMs: count, reserve: count,
  tasks: z.array(z.string().max(240)).max(10),
}).strict();
export const progressSchema = z.object({
  round: count, decision: z.enum(['locate', 'read', 'switch', 'review', 'finish', 'repair', 'done']),
  message: z.string().max(500), passages: count, documents: count, completed: z.array(count).max(10),
}).strict();

const usage = { durationMs: count, inputTokens: count.nullable(), outputTokens: count.nullable(),
  estimatedCny: z.number().nonnegative().nullable() };
export const metricsSchema = z.object({
  ...usage, traceId: z.uuid(), failures: count, restored: count,
  rounds: z.array(z.object({
    ...usage, round: count, model: z.string().max(100).nullable(), status: z.enum(['ok','timeout','error','cancelled']),
    tools: z.array(z.object({ name: z.string().max(60), error: z.string().max(80).optional() }).strict()),
  }).strict()),
}).strict();
export type StudyPlan = z.infer<typeof planSchema>;
export type StudyProgress = z.infer<typeof progressSchema>;
export type Metrics = z.infer<typeof metricsSchema>;
