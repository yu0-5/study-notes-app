import { studyPlan } from '../../shared/studyPlan.js';
import { pageAt } from '../../shared/pdf.js';
import { agentEventSchema, type Evidence, type AgentEvent, type AgentRunRequest, type StudyReport } from '../../shared/agent.js';
import { createSseParser } from '../../shared/sse.js';

export async function streamAgent(input: AgentRunRequest, signal: AbortSignal, onEvent: (event: AgentEvent) => void): Promise<StudyReport> {
  function verify(e: Evidence) {
    const doc = input.documents.find(d => d.id === e.documentId);
    const expectedPage = doc?.format === 'pdf' ? pageAt(doc.normalizedContent, doc.firstPage!, e.start, e.end) : undefined;
    if (!doc || e.page !== expectedPage || doc.contentHash !== e.contentHash ||
      doc.normalizedContent.slice(e.start, e.end) !== e.text) throw new Error('引用与本次原文不一致');
  }
  const combined = AbortSignal.any([signal, AbortSignal.timeout(studyPlan(input).totalMs + 10000)]);
  const response = await fetch('/api/agent/runs/stream', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: combined });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const message = body && typeof body === 'object' && 'message' in body && typeof body.message === 'string' ? body.message : `研读失败，HTTP ${response.status}`;
    throw new Error(message);
  }
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
    await response.body?.cancel(); throw new Error('研读服务没有返回 SSE 数据流');
  }
  const reader = response.body.getReader();
  let runId = ''; let seq = 0; let terminal = false; let report: StudyReport | undefined; let success = false; let failure = '';
  const steps = new Map<string, 'model' | 'tool'>();
  const parser = createSseParser(message => {
    combined.throwIfAborted();
    if (terminal) throw new Error('任务结束后收到额外事件');
    const event = agentEventSchema.parse(JSON.parse(message.data));
    const data = event.data;
    if (message.event !== data.type || event.requestId !== input.requestId || event.seq !== seq + 1 || (runId && event.runId !== runId)) throw new Error('研读事件归属或顺序异常');
    if (!seq) {
      if (data.type !== 'run_started' || data.payload.primaryDocumentId !== input.primaryDocumentId) throw new Error('缺少正确的任务开始事件');
      runId = event.runId;
    } else if (data.type === 'run_started') throw new Error('重复的任务开始事件');
    seq = event.seq;
    if (data.type === 'model_started' || data.type === 'tool_started') {
      if (report || steps.has(data.payload.stepId)) throw new Error('重复或过期的任务步骤');
      steps.set(data.payload.stepId, data.type === 'model_started' ? 'model' : 'tool');
    } else if (['model_finished', 'tool_finished', 'tool_failed'].includes(data.type)) {
      const step = data.payload as { stepId: string };
      if (steps.get(step.stepId) !== (data.type === 'model_finished' ? 'model' : 'tool')) throw new Error('缺少匹配的步骤开始事件');
      steps.delete(step.stepId);
    }
    if (data.type === 'run_budget_exhausted') data.payload.passages?.forEach(verify);
    if (data.type === 'run_metrics' && data.payload.traceId !== runId) throw new Error('调用记录归属异常');
    const candidate = data.type === 'report_ready' ? data.payload
      : data.type === 'run_budget_exhausted' ? data.payload.partial : undefined;
    if (candidate) {
      // A deadline can interrupt an active repair. Only a complete report needs all steps closed.
      if (report || (data.type === 'report_ready' && steps.size)) throw new Error('讲解提交顺序异常');
      for (const section of candidate.sections) {
        if (data.type === 'run_budget_exhausted' && section.basis !== 'source') throw new Error('部分讲解缺少原文依据');
        if (section.basis === 'source' && !section.citations.length) throw new Error('讲解缺少原文引用');
        for (const c of section.citations) {
          verify(c.evidence);
          if (c.evidenceId !== c.evidence.evidenceId || !c.evidence.text.includes(c.quote)) throw new Error('引用与本次原文不一致');
        }
      }
      if (data.type === 'report_ready') report = candidate;
    }
    if (data.type === 'run_completed') { if (!report || steps.size) throw new Error('任务完成时缺少完整讲解'); terminal = true; success = true; }
    if (['run_failed', 'run_cancelled', 'run_budget_exhausted'].includes(data.type)) {
      terminal = true; failure = (data.payload as { message: string }).message;
    }
    onEvent(event);
  });
  try {
    while (true) { combined.throwIfAborted(); const part = await reader.read(); combined.throwIfAborted(); if (part.done) break; parser.push(part.value); }
    parser.finish(); combined.throwIfAborted();
    if (!terminal) throw new Error('连接已结束，但研读任务未完整完成');
    if (!success || !report) throw new Error(failure || '研读未完成');
    return report;
  } finally { try { await reader.cancel(); } catch { /* 连接已关闭 */ } reader.releaseLock(); }
}
