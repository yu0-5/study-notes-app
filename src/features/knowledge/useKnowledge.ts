import { useEffect, useMemo, useRef, useState } from 'react';
import type { KnowledgeAnswer, KnowledgeHit, KnowledgeResult } from '../../../shared/knowledge';
import { apiFetch } from '../../services/apiClient';
import type { StudyDocument } from '../../types/document';

async function post<T>(endpoint: 'search' | 'answer', data: object, signal: AbortSignal): Promise<T> {
  const response = await apiFetch('/api/knowledge/' + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw new Error(typeof result?.message === 'string' ? result.message : '知识库暂时不可用，请稍后重试');
  }
  return result;
}

export type CitedPoint = { text: string; quote: string; hit: KnowledgeHit };
type Job = 'local' | 'dense' | 'answer';
const maxSources = 6;

// TXT、Markdown 阅读器以 LF 分段，PDF 以每一物理页的原始偏移标注。
export function sourceMark(doc: StudyDocument, hit: KnowledgeHit, quote: string = hit.text) {
  const within = hit.text.indexOf(quote);
  if (hit.page && hit.pageOffset !== undefined) {
    return { page: hit.page, offset: hit.pageOffset + within, length: quote.length };
  }
  const offset = doc.content.slice(0, hit.start + within).replace(/\r\n?/g, '\n').length;
  return { page: 1, offset, length: quote.replace(/\r\n?/g, '\n').length };
}

function checkSources(hits: KnowledgeHit[], documents: StudyDocument[], scope?: string[]) {
  const originals = new Map(documents.map(d => [d.id, d]));
  if (new Set(hits.map(h => h.id)).size !== hits.length) throw new Error('片段编号重复，请重新检索');
  for (const hit of hits) {
    const doc = originals.get(hit.documentId);
    if (!doc || (scope && !scope.includes(doc.id)) || !hit.text.trim() || hit.start < 0 ||
        doc.content.slice(hit.start, hit.end) !== hit.text || (doc.format === 'pdf') !== !!hit.page ||
        (hit.page && (hit.pageOffset === undefined || !doc.content.split('\f')[hit.page - 1]?.startsWith(hit.text, hit.pageOffset)))) {
      throw new Error('片段与当前资料不一致，请刷新后重新检索');
    }
  }
}

export function useKnowledge(documents: StudyDocument[], revision: number, initialQuery = '') {
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<string[]>();
  const [snapshot, setSnapshot] = useState<{ result: KnowledgeResult; documents: StudyDocument[] }>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [answer, setAnswer] = useState<CitedPoint[]>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState<Job>();
  const active = useRef<AbortController | null>(null);
  // 资料变动后不再展示旧原文。仅保存笔记时，已经核对过的回答仍可回看。
  const result = snapshot?.documents === documents ? snapshot.result : undefined;
  const ids = useMemo(() => new Set(documents.map(d => d.id)), [documents]);
  const selected = scope?.filter(id => ids.has(id));

  function cancel() {
    active.current?.abort();
    active.current = null;
    setPending(undefined);
  }
  useEffect(() => cancel, [documents, revision]);

  async function run(kind: Job, task: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(kind);
    setError('');
    try {
      await task(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error && !(err instanceof TypeError)
        ? err.message : '连接知识库失败，请检查网络后重试');
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(undefined);
      }
    }
  }

  function reset() {
    cancel();
    setError('');
    setSnapshot(undefined);
    setChosen([]);
    setAnswer(undefined);
  }

  function search(dense = false) {
    if (!query.trim() || !documents.length || selected?.length === 0 || active.current) return;
    if (!dense) reset();
    void run(dense ? 'dense' : 'local', async signal => {
      const data = await post<KnowledgeResult>('search',
        { query: query.trim(), revision, documentIds: selected, ...(dense && { dense: true }) }, signal);
      if (signal.aborted) return;
      if (data.revision !== revision) throw new Error('资料版本已改变，请刷新后重新检索');
      checkSources(data.hits, documents, selected);
      setSnapshot({ result: data, documents });
      setChosen(data.hits.slice(0, maxSources).map(hit => hit.id));
      setAnswer(undefined);
    });
  }

  function ask() {
    if (!result || !chosen.length || result.answerMode === 'off' || answer) return;
    void run('answer', async signal => {
      const data = await post<KnowledgeAnswer>('answer', { query: query.trim(), ids: chosen, revision }, signal);
      if (signal.aborted) return;
      if (data.insufficient) { setAnswer([]); return; }
      if (!data.points.length) throw new Error('回答缺少引用，请重新选择片段');
      const points = data.points.map(({ text, sourceId, quote }) => {
        const hit = result.hits.find(h => h.id === sourceId);
        if (!hit || !chosen.includes(sourceId) || !text.trim() || !quote.trim() || !hit.text.includes(quote)) {
          throw new Error('回答含有无法核对的引用，已停止展示');
        }
        return { text, quote, hit };
      });
      setAnswer(points);
    });
  }

  return {
    query, selected, chosen, result, answer, pending, error, maxSources, cancel, search, ask,
    edit(value: string) { reset(); setQuery(value); },
    restrict(ids?: string[]) { reset(); setScope(ids?.length === documents.length ? undefined : ids); },
    toggle(id: string) {
      if (pending || (!chosen.includes(id) && chosen.length === maxSources)) return;
      setChosen(previous => previous.includes(id) ? previous.filter(key => key !== id) : [...previous, id]);
      setAnswer(undefined);
      setError('');
    },
  };
}
