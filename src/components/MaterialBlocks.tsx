import { useEffect, useRef } from 'react';
import { blockLabels, type MaterialBlock } from '../../shared/blocks';
import { MarkdownPreview } from './MarkdownPreview';

export type StudyActions = {
  teach?: (block: MaterialBlock) => void;
};
export type Mark = { page: number; offset: number; length: number };
export function MaterialBlocks({ blocks, actions, mark, markdown }: {
  markdown?: boolean;
  blocks: MaterialBlock[]; actions?: StudyActions; mark?: Mark;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mark) root.current?.querySelector('.material-hit')?.scrollIntoView?.({ block: 'center' });
  }, [mark]);
  return <div ref={root} className="material-list">
    {blocks.map(b => {
      const hit = mark && b.page === mark.page && b.end > mark.offset && b.start < mark.offset + mark.length;
      const target = b.target === undefined ? undefined : blocks.find(item => item.start === b.target);
      const special = b.type === 'formula' || b.type === 'table' || b.type === 'diagram';
      const content = b.type === 'formula' && !b.text.startsWith('$') ? '$$\n' + b.text + '\n$$' : b.text;
      const teach = special && actions?.teach;
      return <section key={b.id} data-block={b.id} data-teachable={teach ? true : undefined}
        onClick={event => {
          if (!teach || !window.getSelection()?.isCollapsed || !(event.target instanceof Element)) return;
          if (event.target.closest('.katex, table') && !event.target.closest('a, button, details')) teach(b);
        }} className={'material-block' + (hit ? ' material-hit' : '')}>
        {b.type === 'text' && !markdown && !b.text.includes('$') ? <div className="material-plain">{b.text}</div> : <MarkdownPreview content={content} />}
        {target && <button type="button" className="material-button" onClick={() =>
          root.current?.querySelector('[data-block="' + target.id + '"]')?.scrollIntoView({ block: 'center' })}>
          查看对应{blockLabels[target.type]}</button>}
        {special && <div className="material-actions" data-note-selectable="false">
          {actions?.teach && <button type="button" className="material-button" onClick={() => actions.teach?.(b)}>讲解{blockLabels[b.type]}</button>}
          <details><summary>查看源码</summary><pre>{content}</pre></details>
        </div>}
      </section>;
    })}
  </div>;
}
