import type { LessonCue } from '../../../shared/lesson';
import { lessonSentences } from '../../../shared/lessonAudio';

// There is one consumer, the player. Silence between model deltas is never an end of speech.
export function createReplyFeed(actionId: string) {
  const parts: LessonCue[] = [];
  const previews: LessonCue[] = [];
  let wake: (() => void) | undefined;
  let committed = false;
  function push(cue: LessonCue, index: number) {
    if (committed || index !== parts.length || index >= 3 || cue.kind !== 'reply'
      || (index > 0 && cue.id !== parts[0].id)) throw new Error('答疑分句顺序错误');
    parts.push(cue);
    wake?.();
    const shown = {
      ...cue, narration: parts.map(p => p.narration).join(''),
      speechParts: parts.map(p => p.narration),
      board: parts.flatMap(p => p.board),
      citations: [...new Map(parts.flatMap(p => p.citations).map(c => [JSON.stringify(c), c])).values()],
    };
    previews.push(shown);
    return shown;
  }
  function matches(cue: LessonCue | null) {
    return cue?.kind === 'reply' && cue.id === parts[0]?.id && cue.speechParts?.length === parts.length &&
      parts.every((p, i) => p.narration === cue.speechParts?.[i]) &&
      JSON.stringify(cue.board) === JSON.stringify(previews.at(-1)?.board);
  }
  async function available(index: number, signal: AbortSignal) {
    while (!committed && parts.length <= index) {
      signal.throwIfAborted();
      await new Promise<void>(resolve => {
        const notify = () => {
          wake = undefined;
          signal.removeEventListener('abort', notify);
          resolve();
        };
        wake = notify;
        signal.addEventListener('abort', notify, { once: true });
      });
    }
    signal.throwIfAborted();
    return parts.length > index;
  }
  return { actionId, push, matches, available, preview: (index: number) => previews[index],
    text: (index: number) => parts[index].narration, finish() { committed = true; wake?.(); } };
}

// A reply carries one board note per sentence. Existing plans have ordered board items
// and derivation steps, so reveal those in order and always finish with the complete board.
export function boardAtSentence(cue: LessonCue, index: number | null) {
  if (index === null) return cue.board;
  const count = lessonSentences(cue).length;
  if (index >= count - 1) return cue.board;
  const visible = (size: number) => Math.ceil(size * (index + 1) / count);
  return cue.board.slice(0, visible(cue.board.length)).map(item => item.kind === 'derivation'
    ? { ...item, steps: item.steps.slice(0, visible(item.steps.length)) } : item);
}
