import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { AGENT_LIMITS, agentRequestSchema, type AgentEvent, type AgentPayload } from '../../shared/agent.js';
import { createCorpus, runAgent } from '../agent/runtime.js';
import type { AgentModel } from '../agent/modelAdapter.js';

export function createAgentRouter({ acquire, model }: { acquire: () => (() => void) | null; model?: AgentModel }) {
  const router = Router();
  router.post('/api/agent/runs/stream', async (req, res) => {
    const parsed = agentRequestSchema.safeParse(req.body as unknown);
    if (!parsed.success) { res.status(400).json({ message: parsed.error.issues[0]?.message ?? '研读请求无效' }); return; }
    let corpus;
    try { corpus = createCorpus(parsed.data.documents); } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : '资料版本校验失败' }); return;
    }
    const release = acquire();
    if (!release) { res.status(409).json({ message: '已有学习或笔记整理任务，请停止或稍后重试' }); return; }
    const controller = new AbortController(); const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(AGENT_LIMITS.totalMs)]);
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    const runId = randomUUID(); let seq = 0; let terminal = false;
    const send = async (data: AgentPayload) => {
      if (terminal) return;
      if (res.destroyed || res.writableEnded) throw new DOMException('连接已关闭', 'AbortError');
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
      await runAgent(parsed.data, corpus, signal, send, model);
    } catch (error) {
      if (!res.destroyed && !terminal) {
        const timeout = signal.aborted && !controller.signal.aborted;
        try { await send({ type: controller.signal.aborted ? 'run_cancelled' : timeout ? 'run_budget_exhausted' : 'run_failed',
          payload: { code: timeout ? 'RUN_TIMEOUT' : 'RUN_FAILED', message: timeout ? '研读达到时间上限，请缩小目标后重试'
            : error instanceof Error ? error.message.slice(0, 800) : '研读失败，请重试' } }); } catch { /* 下游已关闭 */ }
      }
    } finally {
      controller.abort(); res.off('close', close);
      if (!res.destroyed && !res.writableEnded) res.end();
      corpus.read.clear(); release();
    }
  });
  return router;
}
