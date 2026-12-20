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
