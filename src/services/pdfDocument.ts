import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PAGE_BREAK, PDF_MAX_PAGES } from '../../shared/pdf';

GlobalWorkerOptions.workerSrc = workerUrl;

export function openPdf(data: ArrayBuffer) {
  const assets = new URL(import.meta.env.BASE_URL + 'pdf-assets/', window.location.href).href;
  return getDocument({
    data, cMapUrl: assets + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: assets + 'standard_fonts/', wasmUrl: assets + 'wasm/',
    iccUrl: assets + 'iccs/',
  });
}

export async function extractPdf(data: ArrayBuffer, progress: (message: string) => void, ready?: (pages: number) => void) {
  if (!new TextDecoder().decode(data.slice(0, 1024)).includes('%PDF-')) {
    throw new Error('文件不是有效的 PDF，请检查文件格式');
  }
  const task = openPdf(data);
  try {
    const pdf = await task.promise;
    if (pdf.numPages > PDF_MAX_PAGES) throw new RangeError('PDF 最多支持 300 页，请拆分后再导入');
    ready?.(pdf.numPages);
    const pages: string[] = [];
    let length = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      progress('正在解析 PDF · ' + n + ' / ' + pdf.numPages);
      let text = '';
      try {
        const page = await pdf.getPage(n);
        try {
          const { items } = await page.getTextContent();
          for (const item of items) {
            if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '');
          }
        } finally { page.cleanup(); }
      } catch {
        // 单页缺字也保留物理页序，允许在阅读器中继续识别或补录。
        pages.push('');
        continue;
      }
      const cleaned = text.replace(/[\0\f]/g, ' ').replace(/\r\n?/g, '\n').trim();
      length += cleaned.length;
      if (length > 1_000_000) throw new RangeError('PDF 文字过多，请拆分后再导入');
      pages.push(cleaned);
    }
    return pages.join(PAGE_BREAK);
  } catch (error) {
    if (error instanceof RangeError) throw error;
    if (error instanceof Error && error.name === 'PasswordException') {
      throw new Error('PDF 需要密码，请先解密再导入', { cause: error });
    }
    throw new Error('PDF 无法解析，请检查文件是否损坏或重新导出', { cause: error });
  } finally {
    await task.destroy();
  }
}
