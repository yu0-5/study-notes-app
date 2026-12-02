import type { DocumentSnapshot } from '../../shared/agent.js';

type Block = { start: number; end: number; code: boolean };
export type IndexedSection = { title: string; level: number; parent: number | null; start: number; end: number };
export type IndexedRange = { start: number; end: number; section: number; code: boolean; partialCode: boolean };

// 只识别 Markdown ATX 标题和围栏代码。原文不重写，位置始终按 UTF-16 计算。
export function indexDocument(doc: DocumentSnapshot): { sections: IndexedSection[]; ranges: IndexedRange[] } {
  const source = doc.normalizedContent;
  const sections: IndexedSection[] = [];
  const blocks: Block[] = [];
  let offset = 0; let fence: { char: string; size: number; start: number } | null = null;
  for (const line of source.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const marker = doc.format === 'markdown' ? /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line) : null;
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.size && !marker[2].trim()) {
        blocks.push({ start: fence.start, end: offset + line.length, code: true }); fence = null;
      }
    } else if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = { char: marker[1][0], size: marker[1].length, start: offset };
    } else {
      const heading = doc.format === 'markdown' ? /^ {0,3}(#{1,6})(?:[ \t]+(.*?)|[ \t]*)\r?\n?$/.exec(line) : null;
      if (heading) sections.push({ title: heading[2]?.replace(/[ \t]+#+[ \t]*$/, '').trim() || '未命名章节',
        level: heading[1].length, parent: null, start: offset, end: source.length });
      blocks.push({ start: offset, end: offset + line.length, code: false });
    }
    offset += line.length;
  }
  if (fence) blocks.push({ start: fence.start, end: source.length, code: true });
  if (!sections.length || sections[0].start > 0) sections.unshift({ title: sections.length ? '导言' : '全文', level: 0, parent: null, start: 0, end: source.length });
  const stack: number[] = [];
  sections.forEach((section, i) => {
    section.end = sections[i + 1]?.start ?? source.length;
    while (stack.length && sections[stack.at(-1)!].level >= section.level) stack.pop();
    section.parent = section.level > 0 && stack.length && sections[stack.at(-1)!].level > 0 ? stack.at(-1)! : null;
    stack.push(i);
  });
  const ranges: IndexedRange[] = [];
  let blockIndex = 0;
  sections.forEach((section, sectionIndex) => {
    let pending = section.start; let end = pending; let points = 0;
    const flush = () => {
      if (end > pending) ranges.push({ start: pending, end, section: sectionIndex, code: false, partialCode: false });
      pending = end; points = 0;
    };
    while (blockIndex < blocks.length && blocks[blockIndex].start < section.end) {
      const block = blocks[blockIndex++];
      const chars = Array.from(source.slice(block.start, block.end));
      if (block.code) {
        flush();
        let start = block.start;
        for (let i = 0; i < chars.length; i += 1200) {
          const stop = start + chars.slice(i, i + 1200).join('').length;
          ranges.push({ start, end: stop, section: sectionIndex, code: true, partialCode: chars.length > 1200 || Boolean(fence && block.start === fence.start) });
          start = stop;
        }
        pending = end = block.end;
      } else {
        if (points + chars.length > 1200) flush();
        for (let i = 0; i < chars.length; i += 1200) {
          const part = chars.slice(i, i + 1200);
          end += part.join('').length; points += part.length;
          if (points === 1200) flush();
        }
      }
    }
    flush();
  });
  return { sections, ranges };
}
