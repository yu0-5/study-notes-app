import { isCloud } from '../services/apiClient';
import { fetchOriginal } from '../services/cloudWorkspace';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import { PAGE_BREAK } from '../../shared/pdf';
import type { PdfUpdate } from '../utils/pdfReview';
import type { StudyDocument } from '../types/document';
import { pageBlocks, type Region } from '../../shared/blocks';
import { MaterialBlocks, type Mark, type StudyActions } from './MaterialBlocks';
import { PdfOverlay } from './PdfOverlay';
import { PdfRecognition } from './PdfRecognition';
import { readPdf } from '../services/pdfStorage';

type Props = {
  document: StudyDocument;
  original?: Blob;
  onUpdate?: (id: string, update: PdfUpdate) => void;
  loadingMessage?: string;
  actions?: StudyActions;
  mark?: Mark;
  page: number;
  onPage: (page: number) => void;
  onBack?: () => void;
};

function PdfCanvas({ pdf, page, zoom, children }: { children: React.ReactNode; pdf: PDFDocumentProxy; page: number; zoom: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState('正在绘制页面…');
  useEffect(() => {
    const element = host.current!;
    let task: RenderTask | undefined;
    let revision = 0;
    let width = 0;
    async function draw() {
      const nextWidth = element.clientWidth;
      if (!nextWidth || width === nextWidth) return;
      width = nextWidth;
      const version = ++revision;
      task?.cancel();
      try {
        const source = await pdf.getPage(page);
        if (version !== revision) return;
        const base = source.getViewport({ scale: 1 });
        const view = source.getViewport({ scale: nextWidth / base.width });
        const density = Math.min(window.devicePixelRatio || 1, 2,
          8192 / Math.max(view.width, view.height), Math.sqrt(12_000_000 / (view.width * view.height)));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(view.width * density));
        canvas.height = Math.max(1, Math.floor(view.height * density));
        canvas.setAttribute('aria-label', 'PDF 第 ' + page + ' 页');
        task = source.render({ canvas, viewport: view, transform: [density, 0, 0, density, 0, 0] });
        await task.promise;
        if (version !== revision) return;
        element.replaceChildren(canvas);
        setMessage('');
        source.cleanup();
      } catch {
        if (version === revision) setMessage('页面绘制失败，请切换到文字视图');
      }
    }
    const observer = new ResizeObserver(() => { void draw(); });
    observer.observe(element);
    return () => {
      revision++;
      observer.disconnect();
      task?.cancel();
      element.replaceChildren();
    };
  }, [pdf, page]);
  return <>
    {message && <p className="pdf-status" role="status">{message}</p>}
    <div className="pdf-sheet" style={{ width: zoom + '%' }}><div ref={host} />{children}</div>
  </>;
}

export function PdfReader({ document: doc, original, actions, mark, page, onPage, onBack, onUpdate, loadingMessage }: Props) {
  const pages = useMemo(() => doc.content.split(PAGE_BREAK), [doc.content]);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [failed, setFailed] = useState(false);
  const [asText, setAsText] = useState(false);
  const [zoom, setZoom] = useState(100);

  useEffect(() => {
    let closed = false;
    let task: PDFDocumentLoadingTask | undefined;
    async function load() {
      try {
        const [file, { openPdf }] = await Promise.all([original ?? (isCloud() ? fetchOriginal(doc.id) : readPdf(doc.id)), import('../services/pdfDocument')]);
        if (!file) throw new Error('缺少 PDF 原件');
        const bytes = await file.arrayBuffer();
        if (closed) return;
        task = openPdf(bytes);
        const proxy = await task.promise;
        if (proxy.numPages !== pages.length) throw new Error('PDF 页数与存档不一致');
        if (!closed) setPdf(proxy);
      } catch {
        if (!closed) setFailed(true);
      }
    }
    void load();
    return () => { closed = true; void task?.destroy(); };
  }, [doc.id, original, pages.length]);

  const textMode = asText || failed;
  const current = pages[page - 1] ?? '';
  const [crop, setCrop] = useState<number>();
  const [region, setRegion] = useState<{page:number; area:Region}>();
  const blocks = useMemo(() => pageBlocks(current,page,doc.pdfLayout?.[page]),[current,page,doc.pdfLayout]);
  const box = mark && blocks.find(b => b.region && b.start <= mark.offset && b.end > mark.offset)?.region;
  const selected = region?.page === page ? region.area : undefined;
  return <main className="workspace-column pdf-reader" aria-label="PDF 阅读器">
    <div className="pdf-heading">
      {onBack && <button type="button" onClick={onBack}>← 返回主资料</button>}
      <h3 title={doc.title}>{doc.title}</h3>
      <div className="pdf-switch">
        <button type="button" disabled={failed} aria-pressed={!textMode} onClick={() => setAsText(false)}>原版</button>
        <button type="button" aria-pressed={textMode} onClick={() => setAsText(true)} title="查看提取文字，选中后可加入笔记">文字</button>
      </div>
    </div>
    <div className="pdf-toolbar" role="group" aria-label="PDF 翻页与缩放">
      <button type="button" aria-label="上一页" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹</button>
      <input key={page} type="number" aria-label="跳转页码" min={1} max={pages.length} defaultValue={page}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') { e.currentTarget.value = String(page); e.currentTarget.blur(); }
        }}
        onBlur={e => {
          const n = e.target.valueAsNumber;
          if (Number.isInteger(n) && n > 0 && n <= pages.length) onPage(n);
          else e.target.value = String(page);
        }} />
      <span>/ {pages.length}</span>
      <button type="button" aria-label="下一页" disabled={page >= pages.length} onClick={() => onPage(page + 1)}>›</button>
      {!textMode && <>
        {onUpdate && pdf && !doc.pdfReview?.[page] && <button type="button" className="crop-button" aria-pressed={crop === page}
          onClick={()=>{setRegion(undefined);setCrop(crop===page ? undefined : page);}}>{crop === page ? '拖动框选 · 取消' : '框选识别'}</button>}
        <span className="pdf-divider" />
        <button type="button" aria-label="缩小" disabled={zoom <= 75} onClick={() => setZoom(zoom - 25)}>−</button>
        <button type="button" title="适应宽度" onClick={() => setZoom(100)}>{zoom}%</button>
        <button type="button" aria-label="放大" disabled={zoom >= 250} onClick={() => setZoom(zoom + 25)}>＋</button>
      </>}
    </div>
    {loadingMessage ? <p className="pdf-status" role="status">{loadingMessage}</p>
      : onUpdate && <PdfRecognition doc={doc} pages={pages} page={page} pdf={pdf} onPage={onPage}
        region={selected} clearRegion={()=>setRegion(undefined)} onUpdate={onUpdate} onConfirmed={() => setAsText(true)} />}
    {failed && <p className="pdf-status" role="alert">原件读取失败，已切换到保存的文字。请重新导入以查看原版。</p>}
    <div key={page + '-' + textMode} className="pdf-scroll" tabIndex={0} aria-label={'第 ' + page + ' 页内容'}>
      {textMode && !current && <p className="pdf-status">可在原版核对后添加本页文字。</p>}
      {textMode
        ? <div className="pdf-text" data-note-selectable data-note-page={page}><MaterialBlocks blocks={blocks} actions={actions} mark={mark} /></div>
        : pdf ? <PdfCanvas pdf={pdf} page={page} zoom={zoom}>
          <PdfOverlay pdf={pdf} mark={mark} content={current} region={selected ?? box} crop={crop === page}
            onCrop={area=>{setCrop(undefined);setRegion({page,area});}} />
        </PdfCanvas> : <p role="status">正在打开 PDF…</p>}
    </div>
  </main>;
}
