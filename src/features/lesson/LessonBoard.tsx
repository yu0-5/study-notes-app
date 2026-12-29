import { MarkdownPreview } from '../../components/MarkdownPreview';
import { useEffect, useRef } from 'react';
import type { BoardItem } from '../../../shared/lesson';

import './board.css';

function Relations({ item }: { item: Extract<BoardItem, { kind: 'relations' }> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const surface = canvas.current;
    const container = surface?.parentElement;
    if (!surface || !container) return;
    const elements = Array.from(container.querySelectorAll<HTMLElement>('.lesson-graph-node'));
    // 节点用 DOM 排版。按实际文字盒裁剪连线，避免窄屏或长标签盖住箭头。
    const draw = () => {
      const frame = container.getBoundingClientRect();
      if (!frame.width || !frame.height) return;
      const rects = elements.map(node => node.getBoundingClientRect());
      const crowded = rects.some((r, i) => r.left < frame.left || r.right > frame.right ||
        r.top < frame.top || r.bottom > frame.bottom || rects.slice(0, i).some(b =>
          r.left < b.right + 14 && r.right > b.left - 14 && r.top < b.bottom + 14 && r.bottom > b.top - 14));
      container.classList.toggle('lesson-diagram--crowded', crowded);
      if (crowded) return;
      const ctx = surface.getContext('2d');
      if (!ctx) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 3);
      surface.width = Math.round(frame.width * ratio);
      surface.height = Math.round(frame.height * ratio);
      ctx.scale(ratio, ratio);
      ctx.strokeStyle = '#7750bf';
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      for (const { from, to } of item.edges) {
        const a = rects[item.nodes.findIndex(node => node.id === from)];
        const b = rects[item.nodes.findIndex(node => node.id === to)];
        const x = (a.left + a.right) / 2 - frame.left;
        const y = (a.top + a.bottom) / 2 - frame.top;
        const dx = (b.left + b.right) / 2 - frame.left - x;
        const dy = (b.top + b.bottom) / 2 - frame.top - y;
        const angle = Math.atan2(dy, dx);
        const inset = Math.min(b.width / (2 * Math.abs(Math.cos(angle))), b.height / (2 * Math.abs(Math.sin(angle)))) + 3;
        const tipX = x + dx - Math.cos(angle) * inset;
        const tipY = y + dy - Math.sin(angle) * inset;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(tipX, tipY);
        ctx.moveTo(tipX - 8 * Math.cos(angle - .48), tipY - 8 * Math.sin(angle - .48));
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(tipX - 8 * Math.cos(angle + .48), tipY - 8 * Math.sin(angle + .48));
        ctx.stroke();
      }
    };
    draw();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(draw);
    observer.observe(container);
    elements.forEach(node => observer.observe(node));
    return () => observer.disconnect();
  }, [item]);

  return <figure className="lesson-relations">
    <figcaption><MarkdownPreview inline content={item.label} /></figcaption>
    <div className="lesson-diagram">
      <canvas aria-hidden="true" ref={canvas} />
      {item.nodes.map(node => <span className="lesson-graph-node" key={node.id} style={{ left: node.x + '%', top: node.y + '%' }}>
        <MarkdownPreview inline content={node.label} />
      </span>)}
    </div>
    <ul className="lesson-relations-list" aria-label="图中关系">{item.edges.map(({ from, to }, index) => <li key={from + '-' + to + '-' + index}>
      {item.nodes.find(node => node.id === from)?.label} → {item.nodes.find(node => node.id === to)?.label}
    </li>)}</ul>
  </figure>;
}

function Equation({ latex }: { latex: string }) {
  return <MarkdownPreview content={'$$\n' + latex.replace(/^\$+|\$+$/g, '') + '\n$$'} />;
}

function BoardContent({ item }: { item: BoardItem }) {
  switch (item.kind) {
    case 'note': return <p className="lesson-board-note"><MarkdownPreview inline content={item.label} /></p>;
    case 'relations': return <Relations item={item} />;
    case 'formula': return <section><strong><MarkdownPreview inline content={item.label} /></strong><Equation latex={item.latex} /></section>;
    case 'derivation': return <section className="board-steps"><strong><MarkdownPreview inline content={item.label} /></strong><ol>
      {item.steps.map((s, i) => <li key={i}><Equation latex={s.latex} /><MarkdownPreview inline content={s.reason} /></li>)}</ol></section>;
    case 'highlight': return <section><strong><MarkdownPreview inline content={item.label} /></strong><blockquote><mark><MarkdownPreview inline content={item.quote} /></mark></blockquote></section>;
    case 'table': return <div className="markdown-preview"><table><caption><MarkdownPreview inline content={item.label} /></caption>
      <thead><tr>{item.headers.map((v,i) => <th key={i}><MarkdownPreview content={v} /></th>)}</tr></thead>
      <tbody>{item.rows.map((row,i) => <tr key={i}>{row.map((v,j) => <td key={j}><MarkdownPreview content={v} /></td>)}</tr>)}</tbody>
    </table></div>;
  }
}

export function LessonBoard({ items }: { items: BoardItem[] }) {
  return <section className="lesson-board" aria-label="课堂板书">
    {items.map(item => <BoardContent key={item.id} item={item} />)}
  </section>;
}
