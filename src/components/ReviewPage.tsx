import { isCloud } from '../services/apiClient';
import { useEffect, useRef, useState } from 'react';
import { dueAt, type Flashcard } from '../../shared/cards';
import type { StudyDocument } from '../types/document';
import { ratings, reviewChoices, reviewQueue } from '../utils/review';
import { readSession, writeSession } from '../services/sessionState';
import '../styles/plan.css';
import '../styles/cards.css';

type Props = {
  cards: Flashcard[];
  now: number;
  documents: StudyDocument[];
  disabled: boolean;
  warning?: string;
  hasChanges: boolean;
  onSave: (cards: Flashcard[]) => Promise<boolean>;
  onSource: (card: Flashcard) => void;
  onCreate: () => void;
  onHome: () => void;
};

const display = (time: number) => new Date(time).toLocaleString('zh-CN', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

function StudyCard({ card, label, disabled, revealed, onRate, onReveal, onSource }: {
  card: Flashcard; label: string; disabled: boolean; revealed: boolean;
  onRate: (next: Flashcard) => void; onReveal: () => void; onSource: Props['onSource'];
}) {
  // 回看原文后返回，已翻面的卡保持展开，不要求重新回忆。
  const [preview, setPreview] = useState<Flashcard[] | undefined>(() => {
    if (!revealed) return undefined;
    try { return reviewChoices(card, new Date()); } catch { return undefined; }
  });
  const flip = useRef<HTMLButtonElement>(null);
  useEffect(() => { flip.current?.focus({ preventScroll: true }); }, []);
  function reveal() {
    onReveal();
    setPreview(reviewChoices(card, new Date()));
  }
  function rate(index: number) {
    if (!preview || disabled) return;
    onRate(reviewChoices(card, new Date())[index]);
  }
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (disabled || event.defaultPrevented || event.repeat || event.isComposing ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const el = event.target;
      if (el instanceof HTMLElement && (el.isContentEditable || el.closest('select,input,textarea,dialog'))) return;
      if (event.code === 'Space' && !preview && !(el instanceof HTMLButtonElement)) {
        event.preventDefault(); reveal();
      } else if (preview && /^[1-4]$/.test(event.key)) {
        event.preventDefault(); rate(Number(event.key) - 1);
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  });

  return <article className="plan-card study-face" aria-live="polite">
    <div className="card-meta"><span>{card.schedule ? '复习 · 第 ' + (card.schedule.reps + 1) + ' 次' : '新卡'}</span>
      <small>{label}</small></div>
    <h2>{card.front}</h2>
    {preview ? <>
      <div className="card-answer">{card.back}</div>
      <blockquote>{card.quote}</blockquote>
      <button type="button" onClick={() => onSource(card)}>回看原文 ↗</button>
      <p>根据回忆情况评分，下方为预计下次复习时间。</p>
      <div className="card-ratings">{preview.map((item, i) =>
        <button key={i} type="button" disabled={disabled} onClick={() => rate(i)}>
          <strong>{i + 1} · {ratings[i]}</strong><small>{display(dueAt(item))}</small>
        </button>)}</div>
    </> : <div className="card-reveal">
      <p>先尝试回忆，再核对答案。</p>
      <button ref={flip} className="plan-primary" type="button" onClick={reveal}>查看答案</button>
      <small>空格翻面 · 数字 1–4 评分</small>
    </div>}
  </article>;
}

export default function ReviewPage({ cards, now, documents, disabled, warning, hasChanges, onSave, onSource, onCreate, onHome }: Props) {
  // 筛选、面板与当前翻面状态属于会话级界面状态，回看原文或刷新后恢复。
  const [session] = useState(() => readSession<{ filter?: string; library?: boolean; pinned?: string }>('study-review-session') ?? {});
  const [filter, setFilter] = useState(session.filter ?? '');
  const [library, setLibrary] = useState(session.library ?? false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [count, setCount] = useState(0);
  const scoped = cards.filter(card => !filter || card.documentId === filter);
  const due = reviewQueue(scoped, now);
  // 翻面后即使有别的卡到期，也要先完成当前评分。
  const [pinned, setPinned] = useState(session.pinned ?? '');
  useEffect(() => { writeSession('study-review-session', { filter, library, pinned }); }, [filter, library, pinned]);
  const current = due.find(c => c.id === pinned) ?? due[0];
  const next = Math.min(...scoped.map(dueAt));
  const title = (card: Flashcard) => documents.find(doc => doc.id === card.documentId)?.title +
    (card.page ? ' · 第 ' + card.page + ' 页' : '');

  async function save(item: Flashcard, remove = false) {
    if (disabled) return;
    if (remove && !window.confirm('删除这张闪卡及复习进度？原资料和错题不受影响。')) return;
    if (hasChanges && !window.confirm('本次操作将一并保存工作台中的其他修改，继续吗？')) return;
    const changed = remove ? cards.filter(c => c.id !== item.id) : cards.map(c => c.id === item.id ? item : c);
    if (!await onSave(changed)) {
      setError('保存失败，复习进度未变。请检查存储空间、连接和同步状态后重试。');
      return;
    }
    setError('');
    if (!remove) setCount(n => n + 1);
    setPinned('');
    setMessage(remove ? '已删除闪卡' : '评分已保存 · 下次复习 ' + display(dueAt(item)));
  }

  return <main className="plan-page review-page">
    <div className="plan-wrap">
      <header className="plan-heading"><h1>闪卡复习</h1>
        <button type="button" className="plan-primary" disabled={!documents.length || disabled} onClick={onCreate}>新建闪卡</button>
      </header>
      <div className="review-nav">
        <button type="button" aria-pressed={!library} onClick={() => setLibrary(false)}>待复习 · {due.length}</button>
        <button type="button" aria-pressed={library} onClick={() => setLibrary(true)}>卡片库 · {scoped.length}</button>
        <select aria-label="筛选资料" value={filter} onChange={e => {
          setFilter(e.target.value); setPinned(''); setMessage(''); setError('');
        }}>
          <option value="">全部资料</option>
          {documents.map(doc => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
        </select>
      </div>
      {warning && <p role="alert">{warning}</p>}
      {error && <p role="alert">{error}</p>}
      <p role="status">{message || (isCloud() ? '复习进度随账号同步。' : '复习进度保存在当前浏览器。')}</p>
      {library && scoped.length ? <section className="plan-card card-library">
        {scoped.map(card => <details key={card.id}>
          <summary>{card.front}<small>{!card.schedule ? '新卡' : dueAt(card) <= now ? '已到期' : display(dueAt(card))}</small></summary>
          <div className="card-answer">{card.back}</div>
          <blockquote>{card.quote}</blockquote>
          <p>{title(card)} · 已复习 {card.schedule?.reps ?? 0} 次</p>
          <button type="button" onClick={() => onSource(card)}>回看原文 ↗</button>
          <button type="button" disabled={disabled} onClick={() => save(card, true)}>删除闪卡</button>
        </details>)}
      </section> : current ? <StudyCard key={current.id} card={current} label={title(current)} disabled={disabled}
        revealed={pinned === current.id}
        onReveal={() => setPinned(current.id)} onRate={card => void save(card)} onSource={onSource} /> :
        <section className="plan-card review-empty">
          <h2>{scoped.length ? '本轮复习完成' : '把一个知识点做成一张卡'}</h2>
          <p>{scoped.length ? '下次复习时间 · ' + display(next) :
            documents.length ? '从资料中选一段原文，或在随堂测验的解析里点击「制成闪卡」。' : '先导入一份资料，再开始制卡。'}</p>
          <button type="button" onClick={onHome}>{documents.length ? '返回首页' : '去导入资料'}</button>
        </section>}
      <footer>本次已评分 {count} 次 · 根据记忆表现安排下次复习</footer>
    </div>
  </main>;
}
