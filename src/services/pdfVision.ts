import { apiFetch } from './apiClient';
import { regionSchema, type Region } from '../../shared/blocks';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { imageByteLimit, transcriptionSchema, reviewText } from '../../shared/vision';
import type { PdfReview } from '../utils/pdfReview';

export class RecognitionUnavailable extends Error {}

export async function renderPageImage(pdf: PDFDocumentProxy, n: number, signal: AbortSignal, region?: Region) {
  const page = await pdf.getPage(n);
  signal.throwIfAborted();
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2400 / Math.max(base.width, base.height), Math.sqrt(4_000_000 / (base.width * base.height)));
  const view = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  const [x,y,r,b] = region ? regionSchema.parse(region) : [0,0,1,1];
  canvas.width = Math.max(1, Math.floor(view.width * (r-x)));
  canvas.height = Math.max(1, Math.floor(view.height * (b-y)));
  const task = page.render({ canvas, viewport: view, transform: [1,0,0,1,-view.width*x,-view.height*y], background: '#ffffff' });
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

export async function recognizePage(pdf: PDFDocumentProxy, n: number, signal: AbortSignal, region?: Region): Promise<PdfReview[number]> {
  const image = await renderPageImage(pdf, n, signal, region);
  signal.throwIfAborted();
  const response = await apiFetch('/api/pdf/recognize', { method: 'POST', body: image, signal });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof data?.message === 'string' ? data.message : '识别服务不可用，请检查后端连接';
    if ([409, 429, 503].includes(response.status)) throw new RecognitionUnavailable(message);
    throw new Error(message);
  }
  const parsed = transcriptionSchema.safeParse(data);
  if (!parsed.success) throw new Error('识别结果异常，请重试');
  if (!parsed.data.blocks.length) throw new Error('未识别到文字，请检查原页或手动录入');
  if (region) {
    const [x,y,r,b] = region;
    for (const block of parsed.data.blocks) {
      const [a,c,d,e] = block.region ?? [0,0,1,1];
      block.region = [x+a*(r-x), y+c*(b-y), x+d*(r-x), y+e*(b-y)];
    }
  }
  for (const [i, block] of parsed.data.blocks.entries()) {
    if (block.type !== 'annotation' || block.target === i || !parsed.data.blocks[block.target ?? -1]) delete block.target;
    block.text = block.text.replace(/\r\n?/g, '\n');
  }
  return { blocks: parsed.data.blocks, text: reviewText(parsed.data), uncertain: parsed.data.uncertain };
}
