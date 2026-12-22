import type { LearningHistory } from '../repositories/history.js';
import type { StudyReport } from '../../shared/agent.js';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createTrace } from '../agent/metrics.js';
import { agentRequestSchema, type AgentEvent, type AgentPayload } from '../../shared/agent.js';
import { createCorpus, runAgent } from '../agent/runtime.js';
import type { AgentModel } from '../agent/modelAdapter.js';

export function createAgentRouter({ acquire, model, history }: { history?: LearningHistory; acquire: () => (() => void) | null; model?: AgentModel }) {
  const router = Router();
  router.post('/api/agent/runs/stream', async (req, res) => {
    const parsed = agentRequestSchema.safeParse(req.body as unknown);
    if (!parsed.success) { res.status(400).json({ message: parsed.error.issues[0]?.message ?? '研读请求无效' }); return; }
    if (history && !await history.hasSources(res.locals.userId, parsed.data)) {
      res.status(409).json({ message: '资料已删除或尚未同步，请刷新工作区' }); return;
    }
    let corpus;
    try { corpus = createCorpus(parsed.data.documents); } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : '资料版本校验失败' }); return;
    }
    if (parsed.data.resumeChunks?.some(id => !corpus.hasPassage(id))) {
      res.status(400).json({ message: '上次片段已失效，请重新研读' }); return;
    }
    const release = acquire();
    if (!release) { res.status(409).json({ message: '已有学习或笔记整理任务，请停止或稍后重试' }); return; }
    const controller = new AbortController(); const signal = controller.signal;
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    const runId = randomUUID(); const trace = createTrace(runId); let seq = 0; let terminal = false;
    let report: StudyReport | undefined;
    const send = async (data: AgentPayload) => {
      if (terminal) return;
      if (res.destroyed || res.writableEnded) throw new DOMException('连接已关闭', 'AbortError');
      if (data.type === 'report_ready') report = data.payload;
      if (data.type === 'run_completed' && report && history) {
        try { await history.report(res.locals.userId, runId, parsed.data, report); }
        catch { throw new Error('研读历史保存失败，请重试'); }
      }
      if (['run_completed', 'run_failed', 'run_cancelled', 'run_budget_exhausted'].includes(data.type)) terminal = true;
      const event: AgentEvent = { protocolVersion: 1, requestId: parsed.data.requestId, runId, seq: ++seq, timestamp: new Date().toISOString(), data };
      if (!res.write(`event: ${data.type}\ndata: ${JSON.stringify(event)}\n\n`)) {
        await once(res, 'drain', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
      }
    };
    try {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform'); res.setHeader('X-Accel-Buffering', 'no'); res.flushHeaders();
      await send({ type: 'run_started', payload: { primaryDocumentId: parsed.data.primaryDocumentId } });
      await runAgent(parsed.data, corpus, signal, send, model, undefined, trace);
    } catch (error) {
      if (!res.destroyed && !terminal) {
        try { await send({ type: controller.signal.aborted ? 'run_cancelled' : 'run_failed',
          payload: { code: 'RUN_FAILED', message: error instanceof Error ? error.message.slice(0, 800) : '研读失败，请重试' } }); } catch { /* 下游已关闭 */ }
      }
    } finally {
      if (process.env.AGENT_TRACE === '1') console.info(JSON.stringify({ event: 'study_trace', disconnected: signal.aborted, ...trace.snapshot() }));
      controller.abort(); res.off('close', close);
      if (!res.destroyed && !res.writableEnded) res.end();
      corpus.read.clear(); release();
    }
  });
  return router;
}
