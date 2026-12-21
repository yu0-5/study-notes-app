import { MarkdownPreview } from '../../components/MarkdownPreview';
import { useEffect, useRef } from 'react';
import type { BoardItem } from '../../../shared/lesson';

const width = 600;
const height = 210;

function Relations({ item }: { item: Extract<BoardItem, { kind: 'relations' }> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = '#7750bf';
    ctx.lineWidth = 2;
    for (const { from, to } of item.edges) {
      const start = item.nodes.find(node => node.id === from)!;
      const finish = item.nodes.find(node => node.id === to)!;
      const x1 = start.x * width / 100;
      const y1 = start.y * height / 100;
      const x2 = finish.x * width / 100;
      const y2 = finish.y * height / 100;
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const inset = Math.min(42, Math.hypot(x2 - x1, y2 - y1) / 3);
      const tipX = x2 - Math.cos(angle) * inset;
      const tipY = y2 - Math.sin(angle) * inset;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(tipX, tipY);
      ctx.moveTo(tipX - 11 * Math.cos(angle - 0.45), tipY - 11 * Math.sin(angle - 0.45));
      ctx.lineTo(tipX, tipY);
      ctx.lineTo(tipX - 11 * Math.cos(angle + 0.45), tipY - 11 * Math.sin(angle + 0.45));
      ctx.stroke();
    }
  }, [item]);

  return <figure className="lesson-relations">
    <figcaption><MarkdownPreview inline content={item.label} /></figcaption>
    <div className="lesson-diagram">
      <canvas aria-hidden="true" ref={canvas} width={width} height={height} />
      {item.nodes.map(node => <span className="lesson-graph-node" key={node.id} style={{ left: node.x + '%', top: node.y + '%' }}>
        <MarkdownPreview inline content={node.label} />
      </span>)}
    </div>
    <ul className="sr-only" aria-label="图中关系">{item.edges.map(({ from, to }, index) => <li key={from + '-' + to + '-' + index}>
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
    case 'derivation': return <section><strong><MarkdownPreview inline content={item.label} /></strong><ol>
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
