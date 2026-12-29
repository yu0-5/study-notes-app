import { useEffect, useState } from 'react';
import type { StudyReport } from '../../../shared/agent';
import type { LessonCue, LessonSnapshot } from '../../../shared/lesson';
import type { HistoryItem } from '../../../shared/workspace';
import { MarkdownPreview } from '../../components/MarkdownPreview';
import type { Workspace } from '../../hooks/useWorkspace';
import { jsonRequest } from '../../services/apiClient';
import { LessonBoard } from '../lesson/LessonBoard';
import './history.css';

type Summary = Pick<LessonSnapshot, 'phase' | 'step' | 'outcome'> & {
  segments: LessonCue[];
  history: { question: string; answer: string }[];
};
type Page = { items: HistoryItem[]; more: boolean };
type Detail = { item: HistoryItem; data: StudyReport | Summary };
type Load = { offset: number } | { item: HistoryItem };
type Props = {
  workspace: Pick<Workspace, 'documents' | 'notesById'>;
  onContinue: (item: HistoryItem) => void;
  onNote: (id: string) => void;
};

function HistoryDetail({ item, data, hasDocument, onContinue, onBack }: Detail & {
  hasDocument: boolean; onContinue: Props['onContinue']; onBack: () => void;
}) {
  return <article>
    <button onClick={onBack}>返回历史</button>
    <h2>{item.title}</h2>
    <p>{item.goal}</p>
    <div className="history-actions">
      {'segments' in data && (data.phase === 'completed' ?
        <span>{data.outcome === 'understood' ? '理解检查通过' : data.outcome === 'skipped' ? '已跳过理解检查' : '建议回看补讲'}</span> :
        <>
          <span>上次进度 {Math.min(data.step + 1, data.segments.length)} / {data.segments.length} 段</span>
          {hasDocument && <button className="history-primary" onClick={() => onContinue(item)}>继续这堂课</button>}
        </>)}
      {hasDocument && <button onClick={() => onContinue({ ...item, kind: 'report' })}>打开原资料</button>}
    </div>
    {'sections' in data ? <>
      {data.sections.map(s => <section key={s.id}>
        <h3>{s.title}</h3><MarkdownPreview content={s.markdown} />
        {s.citations.map((c, i) => <blockquote key={i}>
          <strong>{c.evidence.title}{c.evidence.page && ' · 第 ' + c.evidence.page + ' 页'}</strong>
          <MarkdownPreview content={c.quote} />
        </blockquote>)}
      </section>)}
      {data.limitations.map((l, i) => <p key={i}>{l}</p>)}
    </> : <>
      {data.segments.map((s, i) => <section key={s.id}>
        <h3>第 {i + 1} 段</h3><MarkdownPreview content={s.narration} />
        {s.board?.length > 0 && <LessonBoard items={s.board} />}
      </section>)}
      {data.history.map((turn, i) => <section key={i}><h3>{turn.question}</h3><MarkdownPreview content={turn.answer} /></section>)}
    </>}
  </article>;
}

const labels = { all: '全部记录', lesson: '课堂', report: '研读', notes: '笔记' } as const;

export default function HistoryPage({ workspace, onContinue, onNote }: Props) {
  const [page, setPage] = useState<Page & { offset: number }>({ items: [], more: false, offset: 0 });
  const [detail, setDetail] = useState<Detail>();
  const [request, setRequest] = useState<Load | null>({ offset: 0 });
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<keyof typeof labels>('all');
  const [query, setQuery] = useState('');
  const { documents, notesById } = workspace;

  useEffect(() => {
    if (!request) return;
    let active = true;
    async function load(task: Load) {
      if ('item' in task) {
        const data = await jsonRequest<Detail['data']>('/api/history/' + task.item.id);
        if (active) setDetail({ item: task.item, data });
      } else {
        const next = await jsonRequest<Page>('/api/history' + (task.offset ? '?offset=' + task.offset : ''));
        if (active) setPage(prev => {
          // 其他设备可能刚新增了记录。按 ID 去重，分页位置仍按服务端返回的行数计算。
          const items = new Map(prev.items.map(item => [item.id, item]));
          for (const item of next.items) items.set(item.id, item);
          return { more: next.more, items: [...items.values()], offset: task.offset + next.items.length };
        });
      }
      if (active) setRequest(null);
    }
    void load(request).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [request]);

  function fetchHistory(task: Load) {
    setFailed(false);
    setRequest(task);
  }

  function changeFilter(next: keyof typeof labels, value: string) {
    if (request && 'item' in request) setRequest(null);
    setFilter(next);
    setQuery(value);
  }

  const term = query.trim().toLowerCase();
  const items = page.items.filter(item => (filter === 'all' || item.kind === filter)
    && (item.title.toLowerCase().includes(term) || item.goal.toLowerCase().includes(term)));
  const notes = documents.filter(doc => notesById[doc.id]?.trim() && doc.title.toLowerCase().includes(term));
  const loading = !!request && !failed;

  return <main className="history-page">
    <div className="history-body">
      <h1>学习历史</h1>
      {detail ? <HistoryDetail {...detail} hasDocument={documents.some(d => d.id === detail.item.documentId)}
        onContinue={onContinue} onBack={() => setDetail(undefined)} /> : <>
        <div className="history-actions">
          {(['all', 'lesson', 'report', 'notes'] as const).map(key => <button key={key}
            aria-pressed={filter === key} onClick={() => changeFilter(key, '')}>
            {labels[key]}
          </button>)}
          <input type="search" aria-label="筛选学习历史" placeholder={filter === 'notes' ? '按资料名称筛选' : '按标题或目标筛选已加载记录'}
            value={query} onChange={e => changeFilter(filter, e.target.value)} />
        </div>
        {filter === 'notes' ? <>
          {!notes.length && <p role="status">{term ? '没有匹配的笔记。' : '在阅读时记下重点，就可以在这里打开笔记。'}</p>}
          {notes.map(doc => <button className="history-row" key={doc.id} onClick={() => onNote(doc.id)}>
            <span>笔记</span><strong>{doc.title}</strong><small>查看笔记 ↗</small>
          </button>)}
        </> : <>
          {items.map(item => <button className="history-row" key={item.id} disabled={loading}
            onClick={() => fetchHistory({ item })}>
            <span>{labels[item.kind]}</span>
            <strong>{item.title}<small>{loading && 'item' in request && request.item.id === item.id
              ? '正在打开…' : item.goal}</small></strong>
            <time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString()}</time>
          </button>)}
          {request ? failed ? <div role="alert">
            {'item' in request ? '读取详情失败。' : '加载学习记录失败。'}
            <button onClick={() => fetchHistory({ ...request })}>重试</button>
          </div> : <p role="status">正在读取学习记录…</p> : <>
            {!items.length && <p role="status">{page.items.length ? '当前列表没有匹配的记录。' : '完成研读或开始讲解后，可以在这里回看。'}</p>}
            {page.more && <button onClick={() => fetchHistory({ offset: page.offset })}>加载更多</button>}
          </>}
        </>}
      </>}
    </div>
  </main>;
}
