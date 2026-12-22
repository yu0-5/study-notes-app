import type { PrismaClient } from '@prisma/client';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { KnowledgeResult } from '../../shared/knowledge.js';
import { answerKnowledge } from '../knowledge/answer.js';
import { createEncoder } from '../knowledge/embeddings.js';
import { checkRevision, loadHits, OutdatedScope, searchKnowledge } from '../repositories/knowledge.js';

const ids = (schema: z.ZodString, max: number) => z.array(schema).min(1).max(max)
  .refine(values => new Set(values).size === values.length);
const question = { query: z.string().trim().min(1).max(300), revision: z.int().nonnegative() };
const search = z.strictObject({ ...question, dense: z.boolean().optional(),
  documentIds: ids(z.string().min(1).max(200), 1000).optional() });
const answer = z.strictObject({ ...question, ids: ids(z.string().regex(/^[a-f0-9]{64}$/), 6) });

function endpoint(handle: (req: Request, res: Response, signal: AbortSignal) => Promise<void>) {
  return async (req: Request, res: Response) => {
    const client = new AbortController();
    const disconnect = () => { if (!res.writableEnded) client.abort(); };
    res.once('close', disconnect);
    const signal = AbortSignal.any([client.signal, AbortSignal.timeout(90000)]);
    try { await handle(req, res, signal); }
    catch (error) {
      if (res.destroyed) return;
      if (signal.aborted) res.status(504).json({ message: '知识库请求超时，请缩小检索范围后重试' });
      else if (error instanceof OutdatedScope) res.status(409).json({ message: '资料已变化或无法访问，请刷新同步后重新检索' });
      else res.status(503).json({ message: '暂时无法读取知识库，请稍后重试' });
    } finally { res.off('close', disconnect); }
  };
}

export function knowledgeRouter(db: PrismaClient, acquire: () => (() => void) | null, env = process.env) {
  const router = Router();
  const encoder = createEncoder(env);
  const mode = env.DEMO_MODE === '1' ? 'demo' : env.MODEL_API_KEY?.trim() ? 'model' : 'off';
  router.post('/api/knowledge/search', endpoint(async (req, res, signal) => {
    const input = search.safeParse(req.body);
    if (!input.success) { res.status(400).json({ message: '请填写 1 到 300 字的问题，并检查资料范围' }); return; }
    const { dense, ...scope } = input.data;
    if (dense && !encoder) { res.status(400).json({ message: '当前未启用语义增强' }); return; }
    if (dense && !/[\p{L}\p{N}]/u.test(scope.query)) {
      res.status(400).json({ message: '请先输入包含文字或数字的问题' }); return;
    }
    const release = dense ? acquire() : undefined;
    if (dense && !release) { res.status(409).json({ message: '已有学习任务，仍可使用本地检索' }); return; }
    try {
      const result = await searchKnowledge(db, { ...scope, userId: res.locals.userId }, signal, dense ? encoder : undefined);
      res.json({ ...result, answerMode: mode, denseAvailable: !!encoder } satisfies KnowledgeResult);
    } finally { release?.(); }
  }));
  router.post('/api/knowledge/answer', endpoint(async (req, res, signal) => {
    const input = answer.safeParse(req.body);
    if (!input.success) { res.status(400).json({ message: '请填写问题并选择 1 到 6 个原文片段' }); return; }
    if (mode === 'off') { res.status(503).json({ message: '问答模型尚未配置，可继续检索原文' }); return; }
    const { ids, revision, query } = input.data;
    const scope = { userId: res.locals.userId, revision };
    const hits = await loadHits(db, scope, ids);
    const release = acquire();
    if (!release) { res.status(409).json({ message: '已有学习任务，请稍后重试' }); return; }
    try {
      const result = await answerKnowledge(query, hits, signal, mode).catch(() => null);
      signal.throwIfAborted();
      if (!result) { res.status(502).json({ message: '未能生成引文可核对的回答，请调整问题或所选片段后重试' }); return; }
      await checkRevision(db, scope);
      res.json(result);
    } finally { release(); }
  }));
  return router;
}
