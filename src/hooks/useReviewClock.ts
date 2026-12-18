import { useEffect, useState } from 'react';
import { dueAt, type Flashcard } from '../../shared/cards';

export function useReviewClock(cards: Flashcard[]) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const next = cards.reduce((next, c) => dueAt(c) > now ? Math.min(next, dueAt(c)) : next, Infinity);
    if (next === Infinity) return;
    const timer = window.setTimeout(refresh, Math.max(1, Math.min(next - Date.now(), 3600000)));
    window.addEventListener('focus', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [cards, now]);
  return { now, dueCards: cards.filter(card => dueAt(card) <= now).length };
}
