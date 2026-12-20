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
    <figcaption>{item.label}</figcaption>
    <div className="lesson-diagram">
      <canvas aria-hidden="true" ref={canvas} width={width} height={height} />
      {item.nodes.map(node => <span className="lesson-graph-node" key={node.id} style={{ left: node.x + '%', top: node.y + '%' }}>
        {node.label}
      </span>)}
    </div>
    <ul className="sr-only" aria-label="图中关系">{item.edges.map(({ from, to }, index) => <li key={from + '-' + to + '-' + index}>
      {item.nodes.find(node => node.id === from)?.label} → {item.nodes.find(node => node.id === to)?.label}
    </li>)}</ul>
  </figure>;
}

export function LessonBoard({ items }: { items: BoardItem[] }) {
  return <section className="lesson-board" aria-label="课堂板书">
    {items.map(item => item.kind === 'note'
      ? <p className="lesson-board-note" key={item.id}>{item.label}</p>
      : <Relations key={item.id} item={item} />)}
  </section>;
}
