import { z } from 'zod';

export const UNIT_MINUTES = 15;
export const MAX_PLAN_DAYS = 90;
export const dailyLimits = [15, 30, 45, 60, 90, 120] as const;
export const stages = {
  learn: { name: '梳理重点', prompt: '用一个具体例子帮我理解本段资料的核心概念，标出原文依据。' },
  apply: { name: '应用练习', prompt: '围绕本段资料给我两道由浅入深的练习，先给题目和提示，等我回答后再讲解。' },
  recall: { name: '回忆自测', prompt: '用三个简答问题检查我能否独立复述本段重点。先不要揭晓答案。' },
};

const unitSchema = z.object({
  id: z.string().min(1),
  documentId: z.string().min(1),
  pages: z.object({ from: z.int().positive(), to: z.int().positive() }).strict().refine(p => p.from <= p.to).optional(),
  stage: z.enum(['learn', 'apply', 'recall']),
  day: z.iso.date(),
  completedOn: z.iso.date().optional(),
}).strict();

export const planSchema = z.object({
  goal: z.string().trim().min(1).max(100),
  start: z.iso.date(),
  deadline: z.iso.date(),
  dailyMinutes: z.literal(dailyLimits),
  units: z.array(unitSchema).min(1).max(MAX_PLAN_DAYS * 8),
}).strict().refine(p => p.start <= p.deadline &&
  new Set(p.units.map(u => u.id)).size === p.units.length &&
  p.units.every(u => u.day >= p.start && (u.day <= p.deadline || Boolean(u.completedOn))));

export type PlanUnit = z.infer<typeof unitSchema>;
export type StudyPlan = z.infer<typeof planSchema>;
