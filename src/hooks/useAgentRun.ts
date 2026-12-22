import { useEffect, useMemo, useRef, useState } from 'react';
import { streamAgent } from '../services/agentApi';
import { readSession, writeSession } from '../services/sessionState';
import { agentScopeError, createAgentInput, scopePdf, type PageRange, type ScopedDocument } from '../utils/agentInput';
import type { StudyDocument } from '../types/document';
import type { AgentEvent, AgentRunRequest, RunStatus, StudyReport } from '../../shared/agent';

const SESSION_KEY = 'study-agent-session';
type AgentSession = {
  drafts?: Record<string, string>;
  scopes?: Record<string, string[]>;
  ranges?: Record<string, Record<string, PageRange>>;
  records?: Record<string, AgentRecord[]>;
};

// 本页的即时状态按账号隔离，服务端已完成报告另由历史接口读取。
function loadAgentSession(): AgentSession {
  const saved = readSession<AgentSession>(SESSION_KEY);
  if (!saved || typeof saved !== 'object') return {};
  const records = Object.fromEntries(Object.entries(saved.records ?? {}).map(([id, list]) => [id,
    (Array.isArray(list) ? list : []).map(record => record.status === 'running'
      ? { ...record, status: 'cancelled' as const, error: '页面刷新，本次研读已中断，可重试。' }
      : record),
  ]));
  return { ...saved, records };
}

export type AgentRecord = { id: string; primaryDocumentId: string; scopeIds: string[]; goal: string; displayGoal?: string; status: RunStatus;
  events: AgentEvent[]; report?: StudyReport; error?: string; input?: AgentRunRequest; model?: string };
type Active = { id: string; sourceId: string; scopeIds: string[]; controller: AbortController };
type LaunchOptions = { original?: AgentRunRequest; source?: ScopedDocument; displayGoal?: string };
export function useAgentRun(documents: StudyDocument[], selected: StudyDocument | undefined, disabled: boolean) {
  const [session] = useState(loadAgentSession);
  const [drafts, setDrafts] = useState<Record<string, string>>(session.drafts ?? {});
  const prepared = useRef(new Map<string, string>());
  const [scopes, setScopes] = useState<Record<string, string[]>>(session.scopes ?? {});
  const [records, setRecords] = useState<Record<string, AgentRecord[]>>(session.records ?? {});
  const [busy, setBusy] = useState<string | null>(null);
  const activeRef = useRef<Active | null>(null);
  const id = selected?.id ?? '';
  const [ranges, setRanges] = useState<Record<string, Record<string, PageRange>>>(session.ranges ?? {});

  useEffect(() => {
    writeSession(SESSION_KEY, { drafts, scopes, ranges, records } satisfies AgentSession);
  }, [drafts, scopes, ranges, records]);
  const scope = useMemo(() => documents.filter(d => d.id === id || (scopes[id] ?? []).includes(d.id))
    .map(d => scopePdf(d, ranges[id]?.[d.id])), [documents, id, scopes, ranges]);
  const sourceError = useMemo(() => id ? agentScopeError(scope) : '', [id, scope]);
  useEffect(() => () => { const task = activeRef.current; activeRef.current = null; task?.controller.abort(); }, []);

  function update(source: string, recordId: string, change: (r: AgentRecord) => AgentRecord) {
    setRecords(prev => !prev[source]?.some(r => r.id === recordId) ? prev : {
      ...prev, [source]: prev[source].map(r => r.id === recordId ? change(r) : r),
    });
  }
  async function launch(goal: string, { original, source, displayGoal }: LaunchOptions = {}) {
    const requestScope = source ? [source] : scope;
    const scopeError = source ? agentScopeError(requestScope) : sourceError;
    if (!selected || disabled || activeRef.current || (source && source.id !== selected.id) ||
      (!original && scopeError) || !goal.trim() || Array.from(goal.trim()).length > 4000) return;
    const sourceId = original?.primaryDocumentId ?? selected.id;
    const recordId = crypto.randomUUID();
    const task: Active = { id: recordId, sourceId, scopeIds: original?.documents.map(d => d.id) ?? requestScope.map(d => d.id), controller: new AbortController() };
    activeRef.current = task; setBusy(selected.title);
    const record: AgentRecord = { id: recordId, primaryDocumentId: sourceId, scopeIds: task.scopeIds, goal: goal.trim(), displayGoal, status: 'running', events: [] };
    setRecords(prev => ({ ...prev, [sourceId]: [...(prev[sourceId] ?? []).map(r => ({ ...r, input: undefined })), record] }));
    if (!original && !source) setDrafts(prev => ({ ...prev, [sourceId]: '' }));
    try {
      const previous = (records[sourceId] ?? []).filter((r): r is AgentRecord & { report: StudyReport } => r.status === 'completed' && Boolean(r.report));
      const input = original ? { ...original, requestId: crypto.randomUUID() } : await createAgentInput(sourceId, requestScope, goal, source ? [] : previous);
      if (activeRef.current !== task) return;
      task.controller.signal.throwIfAborted();
      update(sourceId, recordId, r => ({ ...r, input }));
      const report = await streamAgent(input, task.controller.signal, event => {
        if (activeRef.current !== task || task.controller.signal.aborted) return;
        // 收到终结事件后仍等待传输完整结束，再正式提交报告。
        update(sourceId, recordId, r => ({ ...r, events: [...r.events, event],
          report: event.data.type === 'run_budget_exhausted' ? event.data.payload.partial : r.report,
          model: event.data.type === 'run_completed' ? event.data.payload.model : r.model }));
      });
      task.controller.signal.throwIfAborted();
      if (activeRef.current === task) update(sourceId, recordId, r => ({ ...r, status: 'completed', report, input: undefined }));
    } catch (error) {
      if (activeRef.current === task) update(sourceId, recordId, r => ({ ...r,
        status: r.events.some(e => e.data.type === 'run_budget_exhausted') ? 'budget_exhausted' : 'failed',
        error: error instanceof Error ? error.message : '研读失败，请重试' }));
    } finally { if (activeRef.current === task) { activeRef.current = null; setBusy(null); } }
  }
  function stop() {
    const task = activeRef.current; if (!task) return;
    activeRef.current = null; task.controller.abort(); setBusy(null);
    update(task.sourceId, task.id, r => ({ ...r, status: 'cancelled', error: '已停止研读，笔记未修改' }));
  }
  function clearDocument(documentId: string) {
    if (activeRef.current?.scopeIds.includes(documentId)) stop();
    prepared.current.delete(documentId);
    setRecords(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== documentId)
      .map(([id, items]) => [id, items.filter(item => !item.scopeIds.includes(documentId))])));
    setDrafts(prev => { const next = { ...prev }; delete next[documentId]; return next; });
    setRanges(prev => Object.fromEntries(Object.entries(prev).filter(([key]) => key !== documentId)
      .map(([key, byDoc]) => [key, Object.fromEntries(Object.entries(byDoc).filter(([doc]) => doc !== documentId))])));
    setScopes(prev => Object.fromEntries(Object.entries(prev).filter(([key]) => key !== documentId).map(([key, ids]) => [key, ids.filter(x => x !== documentId)])));
  }
  const current = records[id] ?? []; const last = current.at(-1);
  const end = last?.events.at(-1)?.data;
  const resumeChunks = end?.type === 'run_budget_exhausted' ? end.payload.passages?.map(p => p.chunkId) : undefined;
  const canRetry = Boolean(last?.input && last.status !== 'completed' && last.scopeIds.every(scopeId => documents.some(d => d.id === scopeId)));
  const canContinue = canRetry && last?.status === 'budget_exhausted' && Boolean(resumeChunks?.length);
  return { draft: drafts[id] ?? '', records: current, scope, sourceError, isReplying: busy !== null, replyingTo: busy,
    changeDraft: (text: string, target = selected?.id) => { if (target) setDrafts(prev => ({ ...prev, [target]: text })); },
    // 打开计划时只准备当前任务的范围和问题，用户仍需主动发送。
    prepareUnit: (target: string, pages: PageRange | undefined, prompt: string) => {
      setScopes(prev => ({ ...prev, [target]: [] }));
      setRanges(prev => ({ ...prev, [target]: pages ? { [target]: pages } : {} }));
      if (!drafts[target]?.trim() || drafts[target] === prepared.current.get(target)) {
        prepared.current.set(target, prompt);
        setDrafts(prev => ({ ...prev, [target]: prompt }));
      }
    },
    ranges: ranges[id],
    setRange: (documentId: string, range: PageRange) => {
      setRanges(prev => ({ ...prev, [id]: { ...prev[id], [documentId]: range } }));
    },
    toggleDocument: (documentId: string) => {
      if (!selected || documentId === id || busy) return;
      setScopes(prev => { const ids = prev[id] ?? []; return { ...prev, [id]: ids.includes(documentId) ? ids.filter(x => x !== documentId) : [...ids, documentId] }; });
    },
    send: (goal = drafts[id] ?? '') => launch(goal), stop, clearDocument,
    explainMistake: (goal: string, source: ScopedDocument, displayGoal: string) => launch(goal, { source, displayGoal }),
    retryLastReply: () => last?.input && last.status !== 'completed' && documents.some(d => d.id === last.primaryDocumentId) &&
      last.scopeIds.every(scopeId => documents.some(d => d.id === scopeId))
      ? launch(last.goal, { original: last.input, displayGoal: last.displayGoal }) : Promise.resolve(),
    canRetry, canContinue,
    continueLast: () => canContinue && last?.input
      ? launch(last.goal, { original: { ...last.input, resumeChunks }, displayGoal: last.displayGoal }) : Promise.resolve(),
  };
}
export type LearningAgent = ReturnType<typeof useAgentRun>;
