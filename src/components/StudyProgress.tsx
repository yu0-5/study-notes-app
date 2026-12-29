import type { AgentRecord } from '../hooks/useAgentRun';

export function StudyProgress({ record, showTrace }: { record: AgentRecord; showTrace: boolean }) {
  const plan = record.events.find(e => e.data.type === 'study_plan')?.data;
  if (plan?.type !== 'study_plan') return null;
  const updates = record.events.flatMap(e => e.data.type === 'study_progress' ? [e.data.payload] : []);
  const latest = updates.at(-1);
  const { label, tasks, rounds } = plan.payload;
  const running = record.status === 'running';
  if (!showTrace) {
    if (!running) return null;
    const reviewing = latest && ['finish', 'repair', 'review'].includes(latest.decision);
    return <p role="status" className="study-progress">{reviewing ? '正在核对讲解与引用…'
      : latest?.passages ? '已读 ' + latest.passages + ' 段原文，正在整理答案…' : '正在查找相关原文…'}</p>;
  }
  const stats = record.events.find(e => e.data.type === 'run_metrics')?.data;
  const trace = stats?.type === 'run_metrics' ? stats.payload : undefined;
  const round = record.events.filter(e => e.data.type === 'model_started').length;
  return <div className="study-progress">
    <details>
      <summary>{label} · 第 {round}/{rounds} 轮{latest && ' · 已读 ' + latest.passages + ' 段'}</summary>
      <ol>{tasks.map((task, i) => <li key={i}>{task}
        <span>{latest?.completed.includes(i) ? '已完成' : running ? '待完成' : '未完成'}</span></li>)}</ol>
      {updates.map(u => <p key={u.round}>第 {u.round} 轮 · {u.message}</p>)}
    </details>
    {running && <p role="status">{latest?.message ?? '正在查找相关依据'}</p>}
    {trace && <details className="study-metrics"><summary>调用详情 · {(trace.durationMs / 1000).toFixed(1)} 秒</summary>
      {trace.restored > 0 && <p>已重新读取 {trace.restored} 段原文</p>}
      <p>输入 {trace.inputTokens ?? '未知'} · 输出 {trace.outputTokens ?? '未知'} tokens · 失败 {trace.failures} 次</p>
      <p>估算费用 {trace.estimatedCny === null ? '未知' : '¥' + trace.estimatedCny.toFixed(6)}</p>
      {trace.rounds.map(r => <p key={r.round}>第 {r.round} 轮 · {r.model ?? '无返回'} · {r.durationMs} ms · 输入 {r.inputTokens ?? '未知'} / 输出 {r.outputTokens ?? '未知'}
        {r.status !== 'ok' && ' · ' + r.status}<br />{r.tools.map(t => t.error ? t.name + ' (' + t.error + ')' : t.name).join(' → ')}</p>)}
      <p>追踪 ID · {trace.traceId}</p>
    </details>}
  </div>;
}

export function SavedPassages({ record }: { record: AgentRecord }) {
  const end = record.events.at(-1)?.data;
  if (record.status !== 'budget_exhausted' || end?.type !== 'run_budget_exhausted' || !end.payload.passages?.length) return null;
  return <aside className="study-passages">
    <strong>已保留 {end.payload.passages.length} 段原文</strong>
    <p>还没有完整讲解。继续研读会按上次的资料范围重新核对这些片段，并开启一次新任务。</p>
    {end.payload.passages.map(p => <details key={p.chunkId}><summary>{p.title} · 第 {p.page ? p.page + ' 页' : p.lineStart + ' 行'}</summary>
      <pre>{p.text}</pre></details>)}
  </aside>;
}
