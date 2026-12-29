import { useState } from 'react';
import type { KnowledgeHit } from '../../../shared/knowledge';
import type { Mark } from '../../components/MaterialBlocks';
import type { CitedPoint } from './useKnowledge';

export type OpenSource = (id: string, mark?: Mark) => void;
type Locate = (hit: KnowledgeHit, quote?: string) => void;

function location(hit: KnowledgeHit) {
  if (hit.page) return '第 ' + hit.page + ' 页';
  return '第 ' + hit.lineStart + (hit.lineEnd > hit.lineStart ? '–' + hit.lineEnd : '') + ' 行';
}

function highlighted(hit: KnowledgeHit) {
  const terms = hit.terms.filter(Boolean).slice(0, 24).sort((a, b) => b.length - a.length);
  if (!terms.length) return hit.text;
  const escaped = terms.map(term => term.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'));
  return hit.text.split(new RegExp('(' + escaped.join('|') + ')', 'iu'))
    .map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part);
}

export function Passage({ hit, index, chosen, disabled, onToggle, onLocate, onExplain }: {
  onExplain?: () => void;
  hit: KnowledgeHit; index: number; chosen: boolean; disabled: boolean;
  onToggle: () => void; onLocate: Locate;
}) {
  const [expanded, setExpanded] = useState(false);
  const long = hit.text.length > 200 || hit.text.split('\n').length > 5;
  return <article className="knowledge-hit" data-chosen={chosen}>
    <header>
      <label>
        <input type="checkbox" checked={chosen} disabled={disabled} onChange={onToggle}
          aria-label={'选择片段 ' + index + ' ' + hit.title} />
        <span>{index}. {hit.title}</span>
      </label>
      <div>
        <button onClick={() => onLocate(hit)}>查看原文</button>
        {onExplain && <button onClick={onExplain}>讲解这段</button>}
      </div>
    </header>
    <div className="knowledge-position">{location(hit)}{hit.heading && hit.heading !== hit.title && hit.heading !== location(hit) && ' · ' + hit.heading}</div>
    <p className={long && !expanded ? 'knowledge-truncated' : ''}>{highlighted(hit)}</p>
    {long && <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起' : '展开整个片段'}
    </button>}
  </article>;
}

function noteText(question: string, points: CitedPoint[]) {
  return ['## ' + question, ...points.map(({ text, quote, hit }) => {
    const params = new URLSearchParams({
      documentId: hit.documentId, page: String(hit.page), offset: String((hit.pageOffset ?? 0) + hit.text.indexOf(quote)), quote,
    });
    const source = hit.page ? '[' + location(hit) + '](#study-pdf?' + params + ')' : location(hit);
    const body = text === quote ? '' : text + '\n\n';
    return body + '> ' + quote.replace(/\r\n?|\n/g, '\n> ') + '\n\n出处　' + hit.title + ' ' + source;
  })].join('\n\n');
}

export function Answer({ question, points, onLocate, onOpen, onAppend, disabled }: {
  question: string; points: CitedPoint[]; onLocate: Locate; onOpen: OpenSource; disabled: boolean;
  onAppend: (text: string, id: string) => { ok: boolean; message: string };
}) {
  const sources = new Map(points.map(({ hit }) => [hit.documentId, hit.title]));
  const [target, setTarget] = useState(points[0]?.hit.documentId);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string }>();
  if (!points.length) return <p role="status">当前片段不足以回答问题。请更换片段，或扩大范围重新检索。</p>;
  return <>
    {points.map(({ text, quote, hit }, i) => <section className="knowledge-point" key={i}>
      <p>{text}</p>
      {quote !== text && <blockquote>{quote}</blockquote>}
      <button title="定位至引用原文" onClick={() => onLocate(hit, quote)}>
        {hit.title} · {location(hit)} ↗
      </button>
    </section>)}
    <div className="knowledge-note">
      {feedback?.ok ? <>
        <span role="status">已加入《{sources.get(target)}》的笔记</span>
        <button onClick={() => onOpen(target)}>查看笔记</button>
      </> : <>
        <select aria-label="笔记所属资料" value={target} onChange={event => setTarget(event.target.value)}>
          {[...sources].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <button className="knowledge-primary" disabled={disabled}
          onClick={() => setFeedback(onAppend(noteText(question, points), target))}>加入笔记</button>
        {feedback && <p role="alert">{feedback.message}</p>}
      </>}
    </div>
  </>;
}
