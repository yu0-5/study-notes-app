import { z } from 'zod';
import { evidenceSchema, snapshotSchema } from './agent.js';

const text = (max: number) => z.string().trim().min(1).max(max);
export const counts = [1, 3, 5] as const;
export const quizRequest = z.strictObject({ document: snapshotSchema, count: z.literal(counts), focus: z.string().trim().max(160) });
export type QuizRequest = z.infer<typeof quizRequest>;
export const letters = ['A', 'B', 'C', 'D'] as const;
export const option = z.enum(letters);
export type Choice = z.infer<typeof option>;
const question = z.strictObject({
  stem: text(350),
  options: z.array(text(220)).length(4).refine(values => new Set(values).size === 4, '选项重复'),
});
export const draftQuestion = question.extend({
  answer: option, explanation: text(600), source: z.int().positive(), quote: text(300),
});
export const solvedQuestion = question.extend({
  answer: option, explanation: text(600), quote: text(300), evidence: evidenceSchema,
}).refine(q => q.evidence.text.includes(q.quote));
export type SolvedQuestion = z.infer<typeof solvedQuestion>;
export const quizPaper = z.strictObject({
  id: z.uuid(), documentId: text(200), contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  questions: z.array(question).min(1).max(5),
});
export type QuizPaper = z.infer<typeof quizPaper>;
export const gradeRequest = z.strictObject({ id: z.uuid(), answers: z.array(option).min(1).max(5) });
export const gradeResult = z.strictObject({
  id: z.uuid(), questions: z.array(solvedQuestion).min(1).max(5), correct: z.int().min(0).max(5),
});
export type Grade = z.infer<typeof gradeResult>;
export const mistakeSchema = z.strictObject({ question: solvedQuestion, picked: option })
  .refine(m => m.picked !== m.question.answer);
export type Mistake = z.infer<typeof mistakeSchema>;

export function score(questions: SolvedQuestion[], answers: Choice[]) {
  if (questions.length !== answers.length) throw new Error('请完成全部题目');
  return questions.filter((q, i) => q.answer === answers[i]).length;
}

export function mistakeKey(q: SolvedQuestion) {
  return JSON.stringify([q.evidence.documentId, q.evidence.contentHash, q.stem]);
}

export function recordMistakes(previous: Mistake[], questions: SolvedQuestion[], answers: Choice[]) {
  const next = new Map(previous.map(m => [mistakeKey(m.question), m]));
  questions.forEach((q, i) => {
    if (q.answer !== answers[i]) next.set(mistakeKey(q), { question: q, picked: answers[i] });
  });
  return Array.from(next.values());
}
