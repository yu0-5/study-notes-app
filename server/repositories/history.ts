import type { PrismaClient, Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import type { AgentRunRequest, StudyReport } from '../../shared/agent.js';
import type { LessonState } from '../lessons/graph.js';

export type Checkpoint = { input: AgentRunRequest; lesson: LessonState };
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));

export function createHistory(db: PrismaClient) {
  async function hasSources(userId: string, input: AgentRunRequest, client: Prisma.TransactionClient = db) {
    const ids = input.documents.map(d => d.id);
    return await client.document.count({ where: { userId, id: { in: ids } } }) === ids.length;
  }

  async function archive(userId: string, id: string, input: AgentRunRequest, kind: 'report' | 'lesson',
    title: string, data: StudyReport | Checkpoint) {
    await db.$transaction(async tx => {
      // 归档和删除共用工作区行锁，避免模型完成后重新保存已删资料。
      await tx.$queryRaw`SELECT 1 FROM "Workspace" WHERE "userId" = ${userId}::uuid FOR SHARE`;
      if (!await hasSources(userId, input, tx)) throw new Error('资料已删除或尚未同步');
      await tx.history.create({ data: { userId, id, kind, title, goal: input.goal,
        sourceIds: input.documents.map(d => d.id), documentId: input.primaryDocumentId, data: json(data) } });
    });
  }

  const ownsLesson = async (userId: string, id: string) =>
    z.uuid().safeParse(id).success && Boolean(await db.history.findFirst({
      where: { userId, id, kind: 'lesson' }, select: { id: true },
    }));

  const router = Router();
  router.use('/api/lessons/:id', async (req, res, next) => {
    if (!await ownsLesson(res.locals.userId, req.params.id)) { res.sendStatus(404); return; }
    next();
  });
  router.get('/api/history', async (req, res) => {
    const rows = await db.history.findMany({
      where: { userId: res.locals.userId }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 51, skip: Math.max(0, Math.min(100000, parseInt(String(req.query.offset)) || 0)),
      select: { id: true, updatedAt: true, documentId: true, kind: true, title: true, goal: true },
    });
    res.json({ items: rows.slice(0, 50), more: rows.length > 50 });
  });
  router.get('/api/history/unfinished', async (_req, res) => {
    // 首页只需要一个续学入口，不把整份课堂快照发给浏览器。
    const item = await db.history.findFirst({
      where: { userId: res.locals.userId, kind: 'lesson' },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, documentId: true, title: true },
    });
    // 恢复会生成一条新课堂记录。上一次已结课时不要再次推荐其旧进度。
    const unfinished = item && await db.history.findFirst({
      where: { userId: res.locals.userId, id: item.id, data: { path: ['lesson', 'phase'], not: 'completed' } },
      select: { id: true },
    });
    res.json({ item: unfinished ? item : null });
  });
  router.get('/api/history/:id', async (req, res) => {
    if (!z.uuid().safeParse(req.params.id).success) { res.sendStatus(404); return; }
    const row = await db.history.findFirst({ where: { userId: res.locals.userId, id: req.params.id } });
    if (!row) { res.sendStatus(404); return; }
    if (row.kind === 'report') { res.json(row.data); return; }
    const { lesson } = row.data as unknown as Checkpoint;
    res.json({ segments: lesson.segments, history: lesson.history, step: lesson.step, phase: lesson.phase,
      outcome: lesson.outcome, latestAnswer: lesson.latestAnswer });
  });
  return {
    router, ownsLesson, hasSources,
    async report(userId: string, id: string, input: AgentRunRequest, report: StudyReport) {
      await archive(userId, id, input, 'report', report.title, report);
    },
    async lesson(userId: string, id: string, revision: number, checkpoint: Checkpoint) {
      const { input, lesson } = checkpoint;
      // 面板卸载会发送 stop。保留关闭之前最后一个可恢复的教学步骤。
      if (lesson.phase === 'stopped') return;
      if (revision === 1) {
        await archive(userId, id, input, 'lesson', lesson.title, checkpoint);
      } else {
        await db.history.updateMany({ where: { userId, id, kind: 'lesson', revision: { lt: revision } },
          data: { revision, data: json(checkpoint) } });
      }
    },
    async checkpoint(userId: string, id: string) {
      const row = await db.history.findFirst({ where: { userId, id, kind: 'lesson' } });
      return row ? row.data as unknown as Checkpoint : null;
    },
  };
}
export type LearningHistory = ReturnType<typeof createHistory>;
