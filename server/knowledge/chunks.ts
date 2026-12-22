import { createHash } from 'node:crypto';
import { indexDocument } from '../agent/documentIndex.js';
import { sparseVector } from './rank.js';

type Source = { id: string; title: string; content: string; format: string };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
// 修改分段或向量词表时升级版本。文件重命名、笔记修改不改变片段。
export const indexVersion = 'k1:';
export const fingerprint = (doc: Pick<Source, 'format' | 'content'>) =>
  indexVersion + hash(doc.format + '\n' + doc.content);

export function splitSource(userId: string, doc: Source) {
  const contentHash = fingerprint(doc);
  const { format, content } = doc;
  if (format !== 'text' && format !== 'markdown' && format !== 'pdf') throw new Error('未知资料格式');
  // 保留 CRLF，便于直接在当前资料上核对原文，偏移不依赖模型返回值。
  const { ranges, sections } = indexDocument({ id: doc.id, title: doc.title, format,
    normalizedContent: content, firstPage: format === 'pdf' ? 1 : undefined, contentHash }, 720);
  const chunks = [];
  let cursor = 0, line = 1;
  function lineAt(position: number) {
    while (cursor < position) if (content[cursor++] === '\n') line++;
    return line;
  }
  for (const [i, range] of ranges.entries()) {
    const section = sections[range.section];
    const previous = ranges[i - 1];
    let { start } = range;
    const { end } = range;
    if (!content.slice(start, end).trim()) continue;
    if (previous?.section === range.section && !range.code && !previous.code && previous.end - previous.start > 96) {
      start -= 80;
      if (/[\uDC00-\uDFFF]/.test(content[start])) start++;
    }
    const text = content.slice(start, end);
    // 重叠部分的首行从上一块末尾反推，避免重复扫描整个长文档。
    const lineStart = start >= cursor ? lineAt(start) : line - (content.slice(start, cursor).match(/\n/g)?.length ?? 0);
    const lineEnd = lineAt(end - 1);
    chunks.push({
      userId, documentId: doc.id, id: hash(JSON.stringify([userId, doc.id, contentHash, start, end])),
      text, heading: section.title.slice(0, 180).replace(/[\uD800-\uDBFF]$/, ''), start, end, lineStart, lineEnd,
      ...(format === 'pdf' && { page: range.section + 1, pageOffset: start - section.start }),
      sparse: sparseVector(text),
    });
  }
  return { chunks, contentHash };
}
