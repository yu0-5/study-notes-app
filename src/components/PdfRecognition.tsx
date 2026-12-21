import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { blockLabels, type BlockKind, type Region } from '../../shared/blocks';
import { MarkdownPreview } from './MarkdownPreview';
import { pageTextLimit, reviewText, type Transcription } from '../../shared/vision';
import type { StudyDocument } from '../types/document';
import { recognizePage, RecognitionUnavailable } from '../services/pdfVision';
import type { PdfUpdate } from '../utils/pdfReview';

type Props = {
  doc: StudyDocument;
  pages: string[];
  pdf?: PDFDocumentProxy;
  page: number;
  onPage: (page: number) => void;
  onUpdate: (id: string, change: PdfUpdate) => void;
  region?: Region;
  clearRegion: () => void;
  onConfirmed: () => void;
};

export function PdfRecognition({ doc, pages, pdf, page, onPage, onUpdate, onConfirmed, region, clearRegion }: Props) {
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<{ from: number; to: number }>();
  const [progress, setProgress] = useState('');
  const [errors, setErrors] = useState<Record<number, string>>({});
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); }, []);
  const draft = doc.pdfReview?.[page];
  const pending = Object.keys(doc.pdfReview ?? {}).map(Number);
  const current = pages[page - 1];
  const missing = pages.flatMap((text, i) => text.trim() || doc.pdfReview?.[i + 1] ? [] : [i + 1]);
  const from = region ? page : range?.from ?? page;
  const to = region ? page : range?.to ?? page;
  const valid = Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to <= pages.length && from <= to;
  const targets = range && !region ? missing.filter(n => n >= from && n <= to) : [page];
  const otherDraft = pending.find(n => n !== page);
  const failed = Object.keys(errors).map(Number);
  const busy = !!progress;
  const text = draft?.text.trim() ?? '';
  const duplicate = current && text && current.includes(text);
  const tooLong = doc.content.length - pages.length + 1 + text.length + (current ? 2 : 0) > 1_000_000;

  function stage(value: string) {
    onUpdate(doc.id, { type: 'stage', page, draft: {
      text: value.replace(/[\0\f]/g, ' '), uncertain: draft?.uncertain ?? [],
    } });
  }
  const blocks = draft?.blocks;
  function edit(index: number, patch?: Partial<Transcription['blocks'][number]>) {
    if (!blocks || !draft) return;
    const updated = patch ? blocks.map((block,i) => i === index ? { ...block, ...patch } : block)
      : blocks.filter((_,i) => i !== index).map(b => ({ ...b, target: b.target === undefined || b.target === index
        ? undefined : b.target > index ? b.target-1 : b.target }));
    const value = reviewText({ blocks: updated, uncertain: [] });
    if (value.length > pageTextLimit) return;
    onUpdate(doc.id, { type: 'stage', page, draft: { ...draft, text: value, blocks: updated.length ? updated : undefined } });
  }
  async function start() {
    if (active.current || !pdf || !valid || !targets.length || targets.length > 20) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setOpen(true);
    try {
      for (const [i, n] of targets.entries()) {
        if (signal.aborted) break;
        setProgress('正在识别第 ' + n + ' 页 · ' + (i + 1) + '/' + targets.length);
        setErrors(prev => { const next = { ...prev }; delete next[n]; return next; });
        try {
          const result = await recognizePage(pdf, n, signal, region);
          if (!signal.aborted && region) clearRegion();
          if (!signal.aborted) onUpdate(doc.id, { type: 'stage', page: n, draft: result });
        } catch (e) {
          if (signal.aborted) break;
          const message = e instanceof Error ? e.message : '页面识别失败';
          setErrors(prev => ({ ...prev, [n]: message }));
          if (e instanceof RecognitionUnavailable || e instanceof TypeError) break;
        }
      }
    } finally {
      active.current = null;
      setProgress('');
      setRange(undefined);
    }
  }

  return <div className="pdf-recognition">
    <div className="pdf-recognition-bar">
      <span role="status">{progress || (draft ? '本页待核对' : doc.pdfVerified?.includes(page) ? '已核对文字'
        : current ? '已提取文字' : '本页未提取到文字')}</span>
      {busy && <button onClick={() => active.current?.abort()}>停止识别</button>}
      {!!otherDraft && <button onClick={() => { onPage(otherDraft); setOpen(true); }}>待核对 {pending.length} 页 ›</button>}
      <button className="pdf-action" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '收起' : draft ? '核对文字' : current ? '补充识别' : '识别文字'}
      </button>
    </div>
    {(open || region) && <div className="pdf-review">
      {failed.length > 0 && <p role="alert">第 {failed.join('、')} 页识别失败。{errors[page] ?? errors[failed[0]]}
        {!errors[page] && <button onClick={() => onPage(failed[0])}>查看失败页</button>}</p>}
      {draft ? <>
        <p>{current ? '仅保留原文字层缺少的部分，确认后追加到本页。' : '请对照原图核对公式和批注，确认后用于研读与课堂。'}</p>
        {draft.uncertain.length > 0 && <p className="pdf-doubt">请核实 · {draft.uncertain.join('、')}</p>}
        {blocks?.length ? blocks.map((block,i) => <div className="pdf-review-block" key={i}>
          <select aria-label={'第 ' + (i+1) + ' 块类型'} value={block.type}
            onChange={e => edit(i,{ type:e.target.value as BlockKind, target: undefined })}>
            {Object.entries(blockLabels).map(([type,label]) => <option key={type} value={type}>{i+1} {label}</option>)}
          </select>
          {block.type === 'annotation' && <select aria-label="批注关联内容" value={block.target ?? ''}
            onChange={e => edit(i, { target:e.target.value === '' ? undefined : Number(e.target.value) })}>
            <option value="">不关联</option>
            {blocks.map((b,j) => i !== j && <option key={j} value={j}>关联 {j+1} {blockLabels[b.type]}</option>)}
          </select>}
          <button type="button" onClick={() => edit(i)}>移除本块</button>
          <textarea aria-label={'第 ' + (i+1) + ' 块原文'} value={block.text} maxLength={pageTextLimit}
            onChange={e => edit(i, { text:e.target.value.replace(/[\0\f]/g,' ') })} />
          {(block.type === 'formula' || block.type === 'table') &&
            <MarkdownPreview content={reviewText({ blocks:[block], uncertain:[] })} />}
        </div>) : <textarea aria-label={'第 ' + page + ' 页待核对文字'} value={draft.text}
          maxLength={pageTextLimit} onChange={e => stage(e.target.value)} placeholder="录入本页文字或以 $$ 包围的 LaTeX 公式" />}
        {duplicate && <p role="alert">这段文字已在本页，无需重复添加。</p>}
        {tooLong && <p role="alert">超过文档文字上限，请精简后确认。</p>}
        <div className="pdf-options">
          <button className="pdf-action" disabled={!text || !!duplicate || tooLong || blocks?.some(b => !b.text.trim())} onClick={() => {
            onUpdate(doc.id, { type: 'confirm', page, text });
            setOpen(false);
            onConfirmed();
          }}>{current ? '确认追加' : '确认使用'}</button>
          <button onClick={() => onUpdate(doc.id, { type: 'discard', page })}>丢弃草稿</button>
        </div>
      </> : !busy && <>
        {region ? <p>仅发送第 {page} 页框选的区域给火山方舟，可能产生费用。<button onClick={clearRegion}>取消选区</button></p> : <>
        {pdf && <>
          <div className="pdf-options">
            <button aria-pressed={!range} onClick={() => setRange(undefined)}>当前页</button>
            {missing.length > 0 && <button aria-pressed={!!range}
              onClick={() => setRange({ from: 1, to: pages.length })}>按范围识别缺字页（{missing.length}）</button>}
          </div>
          {range && <div className="pdf-options">
            <label>从 <input aria-label="识别起始页" type="number" min={1} max={pages.length} value={from || ''}
              onChange={e => setRange({ from: Number(e.target.value), to })} /></label>
            <label>到 <input aria-label="识别结束页" type="number" min={1} max={pages.length} value={to || ''}
              onChange={e => setRange({ from, to: Number(e.target.value) })} /> 页</label>
            <span>只选无文字且无草稿的页面</span>
          </div>}
          <p>{!valid ? '请输入有效页码' : targets.length > 20 ? '单次最多识别 20 页，请缩小范围。'
            : !targets.length ? '此范围没有待识别页面。'
            : '将第 ' + targets.join('、') + ' 页转成图片发送给火山方舟，可能产生费用。'}</p>
        </>}</>}
        <div className="pdf-options">
          {pdf && <button className="pdf-action" onClick={() => void start()}
            disabled={!valid || !targets.length || targets.length > 20}>{region ? '发送并识别选区' : '发送并识别 ' + targets.length + ' 页'}</button>}
          <button onClick={() => stage('')}>手动录入</button>
        </div>
      </>}
    </div>}
  </div>;
}
