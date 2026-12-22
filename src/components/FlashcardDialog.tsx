import { apiFetch } from '../services/apiClient';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cardFaces, cardKey, flashcardSchema, type Flashcard } from '../../shared/cards';
import { letters, type SolvedQuestion } from '../../shared/quiz';
import type { StudyDocument } from '../types/document';
import { sourcePages } from '../utils/sourceQuote';
import '../styles/cards.css';

type Props = {
  question?: SolvedQuestion;
  excerpt?: { text: string; documentId: string; page?: number };
  documents: StudyDocument[];
  selectedId: string;
  initialPage?: number;
  cards: Flashcard[];
  disabled: boolean;
  hasChanges: boolean;
  onClose: () => void;
  onSave: (cards: Flashcard[]) => Promise<boolean>;
};

export default function FlashcardDialog({ question, excerpt, documents, selectedId, initialPage, cards, disabled, hasChanges, onClose, onSave }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const source = useRef<HTMLTextAreaElement>(null);
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [id, setId] = useState(question?.evidence.documentId ?? excerpt?.documentId ?? selectedId);
  const doc = documents.find(d => d.id === id) ?? documents[0];
  const pages = useMemo(() => sourcePages(doc), [doc]);
  const [page, setPage] = useState(question?.evidence.page ?? excerpt?.page ?? initialPage ?? 1);
  const text = pages[page - 1] ?? '';
  const [quote, setQuote] = useState(question?.quote ?? excerpt?.text ?? (text.length <= 1200 ? text.trim() : ''));
  const [front, setFront] = useState(question?.stem ?? '');
  const [back, setBack] = useState(question ?
    question.options[letters.indexOf(question.answer)] + '\n' + question.explanation : '');
  const validQuote = !!quote.trim() && quote.length <= 1200 && text.includes(quote.trim());
  const draft = { documentId: doc.id, page: doc.format === 'pdf' ? page : undefined, quote, front, back };
  const duplicate = cards.some(card => cardKey(card) === cardKey(draft));
  const tooLong = front.length > 200 || back.length > 400;

  useEffect(() => {
    const element = dialog.current!;
    if (element.showModal) element.showModal();
    else element.setAttribute('open', '');
    return () => {
      active.current?.abort();
      if (element.close) element.close();
      else element.removeAttribute('open');
    };
  }, []);

  function changeSource(next: StudyDocument, number: number) {
    const passage = sourcePages(next)[number - 1];
    setId(next.id);
    setPage(number);
    setQuote(passage.length <= 1200 ? passage.trim() : '');
    setFront(''); setBack(''); setError('');
  }

  async function generate() {
    if (active.current || !validQuote) return;
    if ((front || back) && !window.confirm('生成成功后将替换当前问题和答案，继续吗？')) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true); setError('');
    try {
      const response = await apiFetch('/api/cards/suggest', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quote: quote.trim() }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.message || '生成失败，请重试');
        return;
      }
      const result = cardFaces.parse(data);
      if (!controller.signal.aborted) { setFront(result.front); setBack(result.back); }
    } catch {
      if (!controller.signal.aborted) setError('连接失败或候选格式异常，可重试或手动填写。');
    } finally {
      if (active.current === controller) { active.current = null; setPending(false); }
    }
  }

  async function save() {
    const result = flashcardSchema.safeParse({ ...draft, id: crypto.randomUUID() });
    if (!validQuote || !result.success || duplicate || pending || disabled) return;
    if (await onSave([...cards, result.data])) onClose();
    else setError('保存失败，草稿仍在，请检查存储空间、连接和同步状态后重试。');
  }

  return <dialog className="card-dialog" ref={dialog} aria-labelledby="card-title"
    onCancel={event => { event.preventDefault(); if (!disabled) onClose(); }}>
    <header><h2 id="card-title">{question ? '从测验制卡' : excerpt ? '从原文制卡' : '新建闪卡'}</h2>
      <button type="button" onClick={onClose} disabled={disabled}>取消</button></header>
    <fieldset disabled={pending || disabled}>
      {question ? <p>请把选择题改写成无需选项就能回答的问题，核对答案后再保存。</p> : <>
        <label>来源资料<select value={doc.id} onChange={e => changeSource(documents.find(d => d.id === e.target.value)!, 1)}>
          {documents.map(d => <option key={d.id} value={d.id}>{d.title}</option>)}</select></label>
        {doc.format === 'pdf' && <label>来源页<select value={page} onChange={e => changeSource(doc, Number(e.target.value))}>
          {pages.map((_, i) => <option key={i} value={i + 1}>第 {i + 1} 页</option>)}</select></label>}
        <label>选中一段原文，或直接在下方粘贴原文
          <textarea readOnly key={doc.id + '-' + page} rows={4} ref={source} value={text} /></label>
        <button type="button" onClick={() => {
          const { selectionStart, selectionEnd } = source.current!;
          const selected = text.slice(selectionStart, selectionEnd).trim();
          if (!selected || selected.length > 1200) { setError('请选中 1–1200 字的原文'); return; }
          setQuote(selected); setError('');
        }}>使用选中文本</button>
      </>}
      <label>原文依据 · {doc.title}{doc.format === 'pdf' ? ' · 第 ' + page + ' 页' : ''}
        <textarea rows={3} readOnly={!!question} value={quote} maxLength={1200} onChange={e => setQuote(e.target.value)} /></label>
      {!validQuote && <p>请使用当前资料或当前页中连续的一段文字，最多 1200 字。</p>}
      {!question && <div><button type="button" disabled={!validQuote} onClick={generate}>{pending ? '生成中…' : 'AI 拟题'}</button>
        <small> 仅将上方引文发送给 DeepSeek，会消耗 API 额度。也可直接手写。</small></div>}
      <label>正面 · 问题（{front.length}/200）<textarea rows={2} value={front} maxLength={200} onChange={e => setFront(e.target.value)} /></label>
      <label>背面 · 答案（{back.length}/400）<textarea rows={4} value={back} maxLength={400} onChange={e => setBack(e.target.value)} /></label>
    </fieldset>
    {tooLong && <p role="alert">请先精简超出字数限制的内容。</p>}
    {duplicate && <p role="alert">相同来源已有这个问题。</p>}
    {error && <p role="alert">{error}</p>}
    {hasChanges && <p>本次保存也会保存工作台中待提交的修改。</p>}
    <button className="cards-primary" type="button" onClick={save}
      disabled={pending || disabled || !validQuote || duplicate || tooLong || !front.trim() || !back.trim()}>保存闪卡</button>
  </dialog>;
}
