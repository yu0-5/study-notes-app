import { PAGE_BREAK } from '../../shared/pdf.js';
import type { DocumentSnapshot } from '../../shared/agent.js';

type Block = { start: number; end: number; code: boolean };
export type IndexedSection = { title: string; level: number; parent: number | null; start: number; end: number };
export type IndexedRange = { start: number; end: number; section: number; code: boolean; partialCode: boolean };

// 只识别 Markdown ATX 标题和围栏代码。原文不重写，位置始终按 UTF-16 计算。
export function indexDocument(doc: DocumentSnapshot, maxPoints = 1200): { sections: IndexedSection[]; ranges: IndexedRange[] } {
  if (!Number.isSafeInteger(maxPoints) || maxPoints <= 0) throw new RangeError('分段长度无效');
  const source = doc.normalizedContent;
  const sections: IndexedSection[] = [];
  // 每个 PDF 物理页独立分块，保留空页和 UTF-16 偏移，禁止一条证据跨页。
  if (doc.format === 'pdf') {
    const ranges: IndexedRange[] = [];
    let offset = 0;
    for (const page of source.split(PAGE_BREAK)) {
      const section = sections.length;
      const parsed = indexDocument({ ...doc, format: 'text', normalizedContent: page }, maxPoints);
      sections.push({ title: '第 ' + (doc.firstPage! + section) + ' 页', level: 1, parent: null,
        start: offset, end: offset + page.length });
      for (const r of parsed.ranges) {
        ranges.push({ ...r, section, start: offset + r.start, end: offset + r.end });
      }
      offset += page.length + 1;
    }
    return { sections, ranges };
  }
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
        for (let i = 0; i < chars.length; i += maxPoints) {
          const stop = start + chars.slice(i, i + maxPoints).join('').length;
          ranges.push({ start, end: stop, section: sectionIndex, code: true, partialCode: chars.length > maxPoints || Boolean(fence && block.start === fence.start) });
          start = stop;
        }
        pending = end = block.end;
      } else {
        if (points + chars.length > maxPoints) flush();
        for (let i = 0; i < chars.length; i += maxPoints) {
          const part = chars.slice(i, i + maxPoints);
          end += part.join('').length; points += part.length;
          if (points === maxPoints) flush();
        }
      }
    }
    flush();
  });
  return { sections, ranges };
}
