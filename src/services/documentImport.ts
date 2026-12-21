import type { StudyDocument } from '../types/document';

export const DOCUMENT_ACCEPT = '.txt,.md,.pdf';
const MiB = 1024 * 1024;

export function validateTextFile(file: File): string {
  const name = file.name.toLowerCase();
  if (!DOCUMENT_ACCEPT.split(',').some(ext => name.endsWith(ext))) {
    return '请选择 TXT、Markdown 或 PDF 文件';
  }
  if (!file.size) return '文件为空,请选择包含正文的文件';
  const pdf = name.endsWith('.pdf');
  if (file.size > (pdf ? 64 : 1) * MiB) {
    return pdf ? 'PDF 不能超过 64 MiB，请压缩或拆分文件' : '文本文件不能超过 1 MiB';
  }
  return '';
}

export async function readDocument(
  file: File,
  onProgress: (message: string) => void,
  onPreview?: (doc: StudyDocument) => void,
): Promise<StudyDocument> {
  const id = crypto.randomUUID();
  const title = file.name.replace(/\.(txt|md|pdf)$/i, '').trim() || '未命名资料';
  const isPdf = file.name.toLowerCase().endsWith('.pdf');
  let content: string;
  try {
    const buffer = await file.arrayBuffer();
    content = isPdf
      ? await (await import('./pdfDocument')).extractPdf(buffer, onProgress, count => {
        onPreview?.({ id, title, format: 'pdf', content: '\f'.repeat(count - 1) });
      })
      : new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch (error) {
    if (isPdf) throw error instanceof Error ? error : new Error('PDF 读取失败', { cause: error });
    console.error('读取文件失败', error);
    throw new Error('读取文件失败，请检查文件格式或内容', { cause: error });
  }
  if (content.includes('\u0000')) throw new Error('文件包含异常内容，请选择正常的文本文件');
  if (!isPdf && !content.trim()) throw new Error('文件内容为空，请选择包含正文的文件');
  return { id, title, content, format: isPdf ? 'pdf' : /\.md$/i.test(file.name) ? 'markdown' : 'text' };
}
