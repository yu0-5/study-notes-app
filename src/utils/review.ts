import { createEmptyCard, fsrs } from 'ts-fsrs';
import { dueAt, flashcardSchema, type Flashcard } from '../../shared/cards';

const scheduler = fsrs({ enable_fuzz: false });
export const ratings = ['忘记', '困难', '记得', '轻松'] as const;

export function reviewQueue(cards: Flashcard[], now: number) {
  // 逾期优先，同一批新卡保持制卡顺序。
  return cards.filter(c => dueAt(c) <= now)
    .sort((a, b) => (dueAt(a) || Infinity) - (dueAt(b) || Infinity));
}

export function reviewChoices(card: Flashcard, now: Date) {
  const s = card.schedule;
  if (dueAt(card) > now.getTime()) throw new Error('尚未到复习时间');
  const current = s ? { ...s, due: new Date(s.due), last_review: new Date(s.last_review) } : createEmptyCard(now);
  const results = scheduler.repeat(current, now);
  return ([1, 2, 3, 4] as const).map(rating => {
    const next = results[rating].card;
    const schedule = { ...next, due: next.due.toISOString(), last_review: now.toISOString() };
    return flashcardSchema.parse({ ...card, schedule });
  });
}
