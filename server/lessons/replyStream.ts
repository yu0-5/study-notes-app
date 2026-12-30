import { z } from 'zod';
import type { LessonReply } from '../../shared/lesson.js';

const sentence = z.object({
  narration: z.string().trim().min(1).max(120),
  takeaway: z.string().trim().min(1).max(100),
  sourceRef: z.string().max(32).nullable(),
}).strict();
export const sentenceReply = z.object({ sentences: z.array(sentence).min(1).max(3) }).strict();
type Sentence = z.infer<typeof sentence>;

// 只识别 {"sentences":[…]} 的扁平对象边界。字符串中的括号、转义及跨分片的反斜杠都属于原文。
// 不补全残缺 JSON；每个对象先独立校验，结束时再与整次工具调用比对。
export function readReplySentences(publish: (item: Sentence, index: number) => LessonReply) {
  const items: Sentence[] = [];
  const replies: LessonReply[] = [];
  let buffer = '';
  let inArray = false;
  let inItem = false;
  let quoted = false;
  let escaped = false;
  const invalid = () => new SyntaxError('答疑请按顺序返回一至三句，每句只填讲稿、板书和原文编号。');

  function write(delta: string) {
    for (const char of delta) {
      if (!inArray) {
        buffer += char;
        if (char !== '[') continue;
        if (!/^\s*\{\s*"sentences"\s*:\s*\[$/u.test(buffer)) throw invalid();
        inArray = true;
        buffer = '';
        continue;
      }
      if (!inItem) {
        if (char !== '{') { buffer += char; continue; }
        const separator = items.length ? /^\s*,\s*$/u : /^\s*$/u;
        if (!separator.test(buffer) || items.length >= 3) throw invalid();
        buffer = '{';
        inItem = true;
        continue;
      }
      buffer += char;
      if (escaped) { escaped = false; continue; }
      if (quoted && char === '\\') { escaped = true; continue; }
      if (char === '"') { quoted = !quoted; continue; }
      if (quoted || char !== '}') continue;
      let value: unknown;
      try { value = JSON.parse(buffer); } catch { throw invalid(); }
      const item = sentence.parse(value);
      items.push(item);
      replies.push(publish(item, items.length));
      buffer = '';
      inItem = false;
    }
  }

  function finish(result: z.infer<typeof sentenceReply>): LessonReply {
    if (JSON.stringify(items) !== JSON.stringify(result.sentences)) throw invalid();
    return {
      title: replies[0].title,
      narration: replies.map(p => p.narration).join(''),
      board: replies.flatMap(p => p.board),
      citations: [...new Map(replies.flatMap(p => p.citations).map(c => [JSON.stringify(c), c])).values()],
    };
  }
  return { write, finish };
}
