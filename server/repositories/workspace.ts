import { Prisma, type PrismaClient } from '@prisma/client';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import type { WorkspaceData } from '../../shared/workspace.js';
import { fingerprint } from '../knowledge/chunks.js';

const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
const root = () => resolve(process.env.STUDY_FILE_ROOT ?? '.study-data/files');
export const filePath = (userId: string, key: string) => join(root(), userId, key + '.pdf');

export async function stageFile(userId: string, bytes: Buffer) {
  const key = randomUUID();
  await mkdir(join(root(), userId), { recursive: true, mode: 0o700 });
  await writeFile(filePath(userId, key), bytes, { flag: 'wx', mode: 0o600 });
  return key;
}

// 暂存后可能遇到断网或版本冲突。重新打开账号时回收满一天的未引用原件。
// 文件检查与认领共用工作区行锁，已提交的原件即使很旧也不能删除。
async function discardUnused(db: PrismaClient, userId: string, obsolete?: string[]) {
  const keys = obsolete ? [...new Set(obsolete)] : [];
  if (!obsolete) {
    const names = await readdir(join(root(), userId)).catch(() => []);
    const cutoff = Date.now() - 86400000;
    for (const name of names) {
      if (!/^[a-f0-9-]{36}\.pdf$/.test(name)) continue;
      const key = name.slice(0, -4);
      const info = await stat(filePath(userId, key)).catch(() => null);
      if (info?.isFile() && info.mtimeMs < cutoff) keys.push(key);
    }
  }
  if (!keys.length) return;
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 FROM "Workspace" WHERE "userId" = ${userId}::uuid FOR UPDATE`;
    const originals = await tx.document.findMany({ where: { userId, fileKey: { not: null } }, select: { fileKey: true } });
    const used = new Set(originals.map(doc => doc.fileKey));
    for (const key of keys) {
      if (!used.has(key)) await rm(filePath(userId, key), { force: true });
    }
  });
}

export async function readWorkspace(db: PrismaClient, userId: string) {
  await discardUnused(db, userId).catch(() => console.warn('未能清理暂存 PDF，将在下次打开工作区时重试'));
  const orderBy = { position: 'asc' } as const;
  const w = await db.$transaction(tx => tx.workspace.findUniqueOrThrow({
    where: { userId }, include: {
      documents: { orderBy, include: { note: true } }, cards: { orderBy }, mistakes: { orderBy },
    },
  }), { isolationLevel: 'RepeatableRead' });
  return {
    recent: w.recent, revision: w.revision, migrated: w.migrated, plan: w.plan ?? undefined,
    documents: w.documents.map(({ id, title, format, content, layout }) =>
      ({ id, title, format, content, ...(layout as Prisma.JsonObject) })),
    notes: Object.fromEntries(w.documents.filter(d => d.note).map(d => [d.id, d.note!.content])),
    cards: w.cards.map(c => c.data), mistakes: w.mistakes.map(m => m.data),
  };
}

export async function writeWorkspace(db: PrismaClient, userId: string, data: WorkspaceData, migrate: boolean) {
  const { revision, documents, notes, plan, mistakes, cards, uploads } = data;
  const result = await db.$transaction(async tx => {
    // 先抢占当前版本，失败时不触碰子表。迁移仅允许写入未使用过的工作区。
    const updated = await tx.workspace.updateMany({
      where: { userId, revision: migrate ? 0 : revision, ...(migrate && { migrated: false }) },
      data: { revision: { increment: 1 }, plan: plan ? json(plan) : Prisma.DbNull, ...(migrate && { migrated: true }) },
    });
    if (!updated.count) {
      const current = await tx.workspace.findUniqueOrThrow({ where: { userId } });
      return { status: migrate && current.migrated ? 'already' : 'conflict', revision: current.revision, obsolete: [] };
    }
    const prior = await tx.document.findMany({ where: { userId }, select: { id: true, fileKey: true, indexedHash: true } });
    const originals = new Map(prior.map(doc => [doc.id, doc.fileKey]));
    const used = new Set<string>();
    const rows = documents.map(({ id, title, content, format, ...layout }, position) => {
      const fileKey = format === 'pdf' ? uploads[id] ?? originals.get(id) : null;
      if (format === 'pdf' && !fileKey) throw new MissingPdf();
      if (fileKey) used.add(fileKey);
      return { userId, id, title, content, format, position, fileKey, layout: json(layout) };
    });
    for (const key of Object.values(uploads)) {
      if (!await stat(filePath(userId, key)).then(s => s.isFile(), () => false)) throw new MissingPdf();
    }

    const ids = new Set(documents.map(d => d.id));
    const removed = prior.filter(doc => !ids.has(doc.id)).map(d => d.id);
    if (removed.length) {
      await tx.history.deleteMany({ where: { userId, sourceIds: { hasSome: removed } } });
      const { recent } = await tx.workspace.findUniqueOrThrow({ where: { userId }, select: { recent: true } });
      await tx.workspace.update({ where: { userId }, data: { recent: recent.filter(id => ids.has(id)) } });
    }
    // 保留正文未变的索引和向量，删除或修改正文时由外键在同一事务清除旧片段。
    const indexed = new Map(prior.map(doc => [doc.id, doc.indexedHash]));
    const preserve = new Set<string>();
    for (const row of rows) {
      if (!indexed.get(row.id) || indexed.get(row.id) !== fingerprint(row)) continue;
      preserve.add(row.id);
      const { title, layout, position, fileKey } = row;
      await tx.document.update({ where: { userId_id: { userId, id: row.id } }, data: { title, layout, position, fileKey } });
    }
    await tx.document.deleteMany({ where: { userId, ...(preserve.size && { id: { notIn: [...preserve] } }) } });
    const added = rows.filter(row => !preserve.has(row.id));
    if (added.length) await tx.document.createMany({ data: added });
    if (preserve.size) await tx.note.deleteMany({ where: { userId } });
    const entries = Object.entries(notes);
    if (entries.length) await tx.note.createMany({ data: entries.map(([documentId, content]) => ({ userId, documentId, content })) });
    await tx.card.deleteMany({ where: { userId } });
    await tx.mistake.deleteMany({ where: { userId } });
    if (cards.length) await tx.card.createMany({ data: cards.map((c, position) => ({ userId, id: c.id, position, data: json(c) })) });
    if (mistakes.length) await tx.mistake.createMany({ data: mistakes.map((m, position) => ({ userId, position, data: json(m) })) });
    return { status: 'saved', revision: (migrate ? 0 : revision) + 1,
      obsolete: prior.flatMap(d => d.fileKey && !used.has(d.fileKey) ? [d.fileKey] : []) };
  }, { timeout: 20000 });
  await discardUnused(db, userId, result.obsolete).catch(() => console.warn('旧 PDF 将在下次清理时重试'));
  return { status: result.status, revision: result.revision };
}
export class MissingPdf extends Error {}

export async function writeNotes(db: PrismaClient, userId: string, revision: number, notes: Record<string, string>) {
  return db.$transaction(async tx => {
    const changed = await tx.workspace.updateMany({ where: { userId, revision }, data: { revision: { increment: 1 } } });
    if (!changed.count) return false;
    const owned = await tx.document.count({ where: { userId, id: { in: Object.keys(notes) } } });
    if (owned !== Object.keys(notes).length) throw new MissingDocument();
    for (const [documentId, content] of Object.entries(notes)) {
      await tx.note.upsert({ where: { userId_documentId: { userId, documentId } },
        update: { content }, create: { userId, documentId, content } });
    }
    return true;
  });
}
export class MissingDocument extends Error {}

export async function touchDocument(db: PrismaClient, userId: string, id: string) {
  // 阅读顺序单独更新，不抢占内容修订号。
  return db.$executeRaw`UPDATE "Workspace" SET recent = (array_prepend(${id}::text, array_remove(recent, ${id}::text)))[1:30]
    WHERE "userId" = ${userId}::uuid AND EXISTS (
      SELECT 1 FROM "Document" WHERE "userId" = ${userId}::uuid AND "id" = ${id}
    )`;
}
