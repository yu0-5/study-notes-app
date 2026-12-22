import express, { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { notePatch, workspaceSchema } from '../../shared/workspace.js';
import { touchDocument, writeNotes, MissingDocument, filePath, MissingPdf, readWorkspace, stageFile, writeWorkspace } from '../repositories/workspace.js';

export function workspaceRouter(db: PrismaClient) {
  const router = Router();
  router.get('/api/workspace', async (_req, res) => {
    res.json(await readWorkspace(db, res.locals.userId));
  });
  router.patch('/api/workspace/notes', express.json({ limit: '24mb' }), async (req, res) => {
    const input = notePatch.safeParse(req.body);
    if (!input.success) { res.status(400).json({ message: '笔记格式无效' }); return; }
    const { revision, notes } = input.data;
    try {
      const ok = await writeNotes(db, res.locals.userId, revision, notes);
      if (!ok) { res.status(409).json({ message: '笔记版本已过期' }); return; }
      res.json({ revision: revision + 1 });
    } catch (error) {
      if (!(error instanceof MissingDocument)) throw error;
      res.status(404).json({ message: '资料不存在' });
    }
  });
  router.post('/api/workspace/recent/:id', async (req, res) => {
    const changed = await touchDocument(db, res.locals.userId, req.params.id);
    res.sendStatus(changed ? 204 : 404);
  });
  router.post('/api/workspace/pdf', express.raw({ type: 'application/pdf', limit: '64mb' }), async (req, res) => {
    const bytes: unknown = req.body;
    if (!Buffer.isBuffer(bytes) || !bytes.subarray(0, 1024).includes('%PDF-')) {
      res.status(400).json({ message: '请选择有效的 PDF 原件' }); return;
    }
    res.status(201).json({ key: await stageFile(res.locals.userId, bytes) });
  });
  router.get('/api/workspace/pdf/:id', async (req, res) => {
    const userId: string = res.locals.userId;
    const doc = await db.document.findUnique({ where: { userId_id: { userId, id: req.params.id } }, select: { fileKey: true } });
    if (!doc?.fileKey) { res.sendStatus(404); return; }
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'attachment; filename="source.pdf"' });
    res.sendFile(filePath(userId, doc.fileKey), { dotfiles: 'allow' }, err => {
      if (err && !res.headersSent) res.sendStatus(404);
    });
  });
  router.put(['/api/workspace', '/api/workspace/migrate'], express.json({ limit: '24mb' }), async (req, res) => {
    const parsed = workspaceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: '存档校验失败，请检查资料、引用、计划和笔记' }); return;
    }
    try {
      const result = await writeWorkspace(db, res.locals.userId, parsed.data, req.path.endsWith('/migrate'));
      if (result.status === 'conflict') {
        res.status(409).json({ message: '账号已有更新，当前修改尚未写入', revision: result.revision }); return;
      }
      res.json(result);
    } catch (error) {
      if (!(error instanceof MissingPdf)) throw error;
      res.status(422).json({ message: 'PDF 原件不可用，请重新导入' });
    }
  });
  return router;
}
