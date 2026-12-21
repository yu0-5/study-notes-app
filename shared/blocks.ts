import { z } from 'zod';

export const blockType = z.enum(['heading', 'text', 'formula', 'table', 'annotation', 'diagram']);
export type BlockKind = z.infer<typeof blockType>;
export const blockLabels: Record<BlockKind, string> = {
  heading: '标题', text: '正文', formula: '公式', table: '表格', annotation: '批注', diagram: '图示',
};
const unit = z.number().min(0).max(1);
export const regionSchema = z.tuple([unit, unit, unit, unit]).refine(([x,y,r,b]) => x < r && y < b);
export type Region = z.infer<typeof regionSchema>;
export const layoutSchema = z.record(z.string().regex(/^[1-9]\d{0,2}$/), z.array(z.object({
  start: z.number().int().nonnegative(), end: z.number().int().positive(), type: blockType,
  region: regionSchema.optional(), target: z.number().int().nonnegative().optional(),
}).strict()).max(5000));
export type Layout = z.infer<typeof layoutSchema>;
export type MaterialBlock = Layout[string][number] & { id: string; page: number; text: string };
export const blockId = (page: number, start: number) => 'p' + page + '-' + start;

// Layout is metadata only. It may never change the text or extend the selected page range.
export function validLayout(content: string, firstPage: number, layout: Layout) {
  const pages = content.split('\f');
  return Object.entries(layout).every(([key, entries]) => {
    const source = pages[Number(key) - firstPage];
    if (source === undefined) return false;
    const starts = new Set(entries.map(b => b.start));
    let cursor = 0;
    for (const b of entries) {
      if (b.start < cursor || b.end <= b.start || b.end > source.length ||
          source.slice(b.start, b.end).trim().length !== b.end - b.start ||
          (b.target !== undefined && (b.type !== 'annotation' || b.target === b.start || !starts.has(b.target)))) return false;
      cursor = b.end;
    }
    return true;
  });
}

// Offsets are UTF-16 positions in a physical page. Never normalize the quoted source here.
export function pageBlocks(source: string, page: number, layout: Layout[string] = []): MaterialBlock[] {
  const result: MaterialBlock[] = [];
  const emit = (start: number, end: number, type: BlockKind, meta?: Layout[string][number]) => {
    const raw = source.slice(start, end);
    const text = raw.trim();
    if (!text) return;
    start += raw.length - raw.trimStart().length;
    const target = type === 'annotation' ? (meta ? meta.target : result.at(-1)?.start) : undefined;
    result.push({ ...meta, start, end: start + text.length, id: blockId(page, start), type, text, page, target });
  };
  function infer(from: number, to: number) {
    const lines = [...source.slice(from, to).matchAll(/[^\n]+|\n/g)].filter(m => m[0] !== '\n');
    let start = from;
    const pos = (i: number) => from + lines[i].index;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i][0].trim();
      const at = pos(i);
      const next = lines[i+1]?.[0] ?? '';
      let type: BlockKind;
      if (/^#{1,6}\s/.test(line)) type = 'heading';
      else if (/^【批注】/.test(line)) type = 'annotation';
      else if (/^【图示】/.test(line)) type = 'diagram';
      else if (/^(\x60{3,}|~~~)/.test(line)) {
        const fence = line.slice(0,3);
        while (i+1 < lines.length && !lines[++i][0].trim().startsWith(fence)) { /* skip code */ }
        continue;
      } else if (/^\$\$/.test(line)) {
        type = 'formula';
        if (!line.slice(2).endsWith('$$')) {
          let j = i + 1;
          while (j < lines.length && !lines[j][0].trimEnd().endsWith('$$')) j++;
          if (j === lines.length) break;
          i = j;
        }
      } else if (/^\$[^$]+\$$/.test(line) || !line.includes('|') && !line.includes('$') && /^[^。]{1,100}=[^。]{1,180}$/u.test(line) && /[∑Σβσ∫√^_]|\\(frac|sum|hat|beta)/u.test(line)) type = 'formula';
      else if (line.includes('|') && i+1 < lines.length && pos(i+1) === at + lines[i][0].length + 1 && /^\s*\|?\s*:?-+:?\s*\|/.test(next)) {
        type = 'table';
        while (i+1 < lines.length && lines[i+1][0].includes('|') && pos(i+1) === pos(i)+lines[i][0].length+1) i++;
      } else {
        if (i+1 < lines.length && pos(i+1) > at + lines[i][0].length + 1) {
          emit(start, pos(i+1), 'text');
          start = pos(i+1);
        }
        continue;
      }
      emit(start, at, 'text');
      start = pos(i) + lines[i][0].length;
      emit(at, start, type);
    }
    emit(start, to, 'text');
  }
  let cursor = 0;
  for (const meta of layout) {
    if (meta.start < cursor || meta.end <= meta.start || meta.end > source.length) continue;
    infer(cursor, meta.start);
    emit(meta.start, meta.end, meta.type, meta);
    cursor = meta.end;
  }
  infer(cursor, source.length);
  return result;
}
