import { z } from 'zod';

const content = (limit: number) => z.string().trim().min(1).max(limit);
export const excerptSchema = z.strictObject({ quote: content(1200) });
export const cardFaces = z.strictObject({ front: content(200), back: content(400) });

// 仅保存评分后的调度状态。新卡在第一次翻面评分时初始化。
const natural = z.int().nonnegative();
const schedule = z.strictObject({
  due: z.iso.datetime(), last_review: z.iso.datetime(),
  stability: z.number().positive(), difficulty: z.number().min(1).max(10),
  scheduled_days: natural, learning_steps: natural,
  reps: z.int().positive(), lapses: natural, state: z.literal([1, 2, 3]),
}).refine(s => s.lapses <= s.reps && Date.parse(s.due) > Date.parse(s.last_review));

export const flashcardSchema = cardFaces.extend({
  id: z.uuid(), documentId: z.string().min(1), page: z.int().positive().optional(),
  quote: excerptSchema.shape.quote, schedule: schedule.optional(),
});
export type Flashcard = z.infer<typeof flashcardSchema>;
export type CardDraft = Omit<Flashcard, 'id' | 'schedule'>;

export function cardKey(card: CardDraft) {
  return JSON.stringify([card.documentId, card.page, card.front.trim().replace(/\s+/g, ' ')]);
}
export function dueAt(card: Flashcard) {
  return card.schedule ? Date.parse(card.schedule.due) : 0;
}
