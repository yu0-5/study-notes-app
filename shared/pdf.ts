// PDF 提取时清除页内换页符，空页仍占一个位置。页码从 1 开始。
export const PDF_MAX_PAGES = 300;
export const PAGE_BREAK = '\f';

export function versionText(content: string, firstPage?: number) {
  return firstPage === undefined ? content : 'pdf:' + firstPage + ':' + content;
}

export function pageAt(content: string, firstPage: number, start: number, end: number) {
  if (start < 0 || end > content.length || end <= start || content.slice(start, end).includes(PAGE_BREAK)) {
    throw new Error('引用超出 PDF 单页范围');
  }
  return firstPage + content.slice(0, start).split(PAGE_BREAK).length - 1;
}
