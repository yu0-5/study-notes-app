import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Mark } from './MaterialBlocks';
import type { Region } from '../../shared/blocks';

function style([x,y,r,b]: Region) {
  return { left:x*100+'%', top:y*100+'%', width:(r-x)*100+'%', height:(b-y)*100+'%' };
}

async function locateText(pdf: PDFDocumentProxy, mark: Mark, content: string): Promise<Region[]> {
  const source = await pdf.getPage(mark.page);
  const { items } = await source.getTextContent();
  const view = source.getViewport({scale:1});
  let raw = '';
  const boxes: { start:number; end:number; rect:Region }[] = [];
  for (const item of items) {
    if (!('str' in item)) continue;
    const start = raw.length;
    raw += item.str.replace(/[\0\f]/g,' ').replace(/\r\n?/g,'\n');
    const [a,b,,,x,y] = item.transform;
    const length = Math.hypot(a,b);
    if (length && item.str.trim() && item.width && item.height) {
      const corners = [[0,-.18],[1,-.18],[1,.92],[0,.92]].map(([u,v]) =>
        view.convertToViewportPoint(x+(u*item.width*a-v*item.height*b)/length,y+(u*item.width*b+v*item.height*a)/length));
      const xs = corners.map(c => c[0]/view.width);
      const ys = corners.map(c => c[1]/view.height);
      boxes.push({ start, end: raw.length, rect:[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)] });
    }
    if (item.hasEOL) raw += '\n';
  }
  if (!content.startsWith(raw.trim()) || mark.offset + mark.length > raw.trim().length) return [];
  const pos = mark.offset + raw.length - raw.trimStart().length;
  return boxes.filter(b => b.start < pos+mark.length && b.end > pos).map(b => b.rect);
}

export function PdfOverlay({ pdf, mark, content, region, crop, onCrop }: {
  pdf: PDFDocumentProxy; mark?: Mark; content:string; region?:Region; crop:boolean; onCrop:(r:Region) => void;
}) {
  const [resolved,setResolved] = useState<{mark:Mark; boxes:Region[]}>();
  const [selection, setSelection] = useState<Region>();
  const anchor = useRef<[number,number] | null>(null);
  const first = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!mark || region) return;
    let stale = false;
    void locateText(pdf,mark,content).catch(() => []).then(boxes => { if (!stale) setResolved({mark,boxes}); });
    return () => { stale = true; };
  },[mark,content,pdf,region]);
  const boxes = region ? [region] : resolved && resolved.mark === mark ? resolved.boxes : [];
  useEffect(() => {
    if (!boxes.length || !first.current) return;
    const parent = first.current.parentElement!;
    const observer = new ResizeObserver(() => {
      if (parent.clientHeight > 1) first.current?.scrollIntoView?.({block:'center',inline:'center'});
    });
    observer.observe(parent);
    return () => observer.disconnect();
  },[mark,resolved,region,boxes.length]);

  function point(e: React.PointerEvent): [number,number] {
    const box=e.currentTarget.getBoundingClientRect();
    const clamp=(n:number)=>Math.max(0,Math.min(1,n));
    return [clamp((e.clientX-box.x)/box.width),clamp((e.clientY-box.y)/box.height)];
  }
  function area(e: React.PointerEvent): Region {
    const [x,y]=anchor.current!;
    const [r,b]=point(e);
    return [Math.min(x,r),Math.min(y,b),Math.max(x,r),Math.max(y,b)];
  }
  return <>
    {boxes.map((b,i) => <span key={i} ref={i===0 ? first : undefined} className="source-box" style={style(b)} />)}
    {crop && <div className="pdf-crop" onPointerDown={e=>{
      anchor.current=point(e); setSelection(undefined); e.currentTarget.setPointerCapture(e.pointerId);
    }} onPointerMove={e=>{if(anchor.current)setSelection(area(e));}}
    onPointerCancel={()=>{anchor.current=null;setSelection(undefined);}}
    onPointerUp={e=>{
      if (!anchor.current) return;
      const r=area(e);
      anchor.current=null;setSelection(undefined);
      if(r[2]-r[0]>.01 && r[3]-r[1]>.01) onCrop(r);
    }}>{selection && <span style={style(selection)} />}</div>}
  </>;
}
