import type { PDFDocumentProxy } from 'pdfjs-dist';
import { imageByteLimit, transcriptionSchema, reviewText } from '../../shared/vision';
import type { PdfReview } from '../utils/pdfReview';

export class RecognitionUnavailable extends Error {}

export async function renderPageImage(pdf: PDFDocumentProxy, n: number, signal: AbortSignal) {
  const page = await pdf.getPage(n);
  signal.throwIfAborted();
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2400 / Math.max(base.width, base.height), Math.sqrt(4_000_000 / (base.width * base.height)));
  const view = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(view.width));
  canvas.height = Math.max(1, Math.ceil(view.height));
  const task = page.render({ canvas, viewport: view, background: '#ffffff' });
  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await task.promise;
    signal.throwIfAborted();
    const image = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', 0.92));
    if (!image || image.size > imageByteLimit) throw new Error('图片压缩失败或超过 4 MiB，请手动录入');
    return image;
  } finally {
    signal.removeEventListener('abort', cancel);
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
}

export async function recognizePage(pdf: PDFDocumentProxy, n: number, signal: AbortSignal): Promise<PdfReview[number]> {
  const image = await renderPageImage(pdf, n, signal);
  signal.throwIfAborted();
  const response = await fetch('/api/pdf/recognize', { method: 'POST', body: image, signal });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof data?.message === 'string' ? data.message : '识别服务不可用，请检查后端连接';
    if ([409, 429, 503].includes(response.status)) throw new RecognitionUnavailable(message);
    throw new Error(message);
  }
  const parsed = transcriptionSchema.safeParse(data);
  if (!parsed.success) throw new Error('识别结果异常，请重试');
  if (!parsed.data.blocks.length) throw new Error('未识别到文字，请检查原页或手动录入');
  return { text: reviewText(parsed.data), uncertain: parsed.data.uncertain };
}
