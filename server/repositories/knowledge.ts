import type { Prisma, PrismaClient } from '@prisma/client';
import type { KnowledgeHit } from '../../shared/knowledge.js';
import { indexVersion, splitSource } from '../knowledge/chunks.js';
import { rank, type RankChunk } from '../knowledge/rank.js';
import { maxNewVectors, type Encoder } from '../knowledge/embeddings.js';

export class OutdatedScope extends Error {}
type Scope = { userId: string; revision: number };
type Search = Scope & { query: string; documentIds?: string[] };

export async function checkRevision(db: Prisma.TransactionClient, { userId, revision }: Scope) {
  if (!await db.workspace.count({ where: { userId, revision } })) throw new OutdatedScope();
}

// 旧账号无需导入。索引和工作区使用同一把行锁，批量回填期间不会复活已删除资料。
async function prepare(db: PrismaClient, scope: Search, signal: AbortSignal) {
  const { userId, documentIds } = scope;
  const where = { userId, ...(documentIds && { id: { in: documentIds } }) };
  const stale = { ...where, OR: [{ indexedHash: null }, { NOT: { indexedHash: { startsWith: indexVersion } } }] };
  if (!await db.document.count({ where: stale })) return;
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 FROM "Workspace" WHERE "userId" = ${userId}::uuid FOR UPDATE`;
    await checkRevision(tx, scope);
    const pending = await tx.document.findMany({ where: stale, select: { id: true, title: true, format: true, content: true } });
    for (const doc of pending) {
      signal.throwIfAborted();
      const { chunks, contentHash } = splitSource(userId, doc);
      await tx.knowledgeChunk.deleteMany({ where: { userId, documentId: doc.id } });
      for (let i = 0; i < chunks.length; i += 128) {
        signal.throwIfAborted();
        await tx.knowledgeChunk.createMany({ data: chunks.slice(i, i + 128) });
      }
      await tx.document.update({ where: { userId_id: { userId, id: doc.id } }, data: { indexedHash: contentHash } });
    }
  }, { timeout: 55000 });
}

const fields = {
  id: true, documentId: true, heading: true, text: true, start: true, end: true,
  lineStart: true, lineEnd: true, page: true, pageOffset: true, document: { select: { title: true } },
} as const;

// 只从当前账号的存档取正文和位置，前端不能在问答请求中替换片段内容。
export async function loadHits(db: PrismaClient, scope: Scope, ids: string[]): Promise<KnowledgeHit[]> {
  const rows = await db.knowledgeChunk.findMany({
    where: { userId: scope.userId, id: { in: ids } }, select: fields,
  });
  await checkRevision(db, scope);
  if (rows.length !== ids.length) throw new OutdatedScope();
  return ids.map(id => {
    const { document, page, pageOffset, ...chunk } = rows.find(r => r.id === id)!;
    return { ...chunk, title: document.title, score: 0, terms: [], ...(page && { page, pageOffset: pageOffset! }) };
  });
}

// 大资料按批保留各批候选，再统一重排。避免一次将整个知识库的 JSON 词频反序列化进内存。
const batch = 1024;
async function candidates(db: PrismaClient, scope: Search, signal: AbortSignal) {
  const { userId, documentIds, query } = scope;
  const where = { userId, ...(documentIds && { documentId: { in: documentIds } }) };
  const count = await db.knowledgeChunk.count({ where });
  const pool: RankChunk[] = [];
  for (let skip = 0; skip < count; skip += batch) {
    signal.throwIfAborted();
    const rows = await db.knowledgeChunk.findMany({
      where, orderBy: [{ document: { position: 'asc' } }, { start: 'asc' }], skip, take: batch,
      select: { id: true, text: true, documentId: true, heading: true, sparse: true },
    });
    const chunks = rows.map(row => ({ ...row, sparse: row.sparse as Record<string, number> }));
    if (count <= batch) pool.push(...chunks);
    else {
      const top = new Set(rank(query, chunks, 36).map(hit => hit.id));
      pool.push(...chunks.filter(chunk => top.has(chunk.id)));
    }
  }
  return { count, pool };
}

async function enhance(db: PrismaClient, scope: Search, pool: RankChunk[], encoder: Encoder, signal: AbortSignal) {
  const { userId, query } = scope;
  const stored = await db.knowledgeChunk.findMany({
    where: { userId, id: { in: pool.map(c => c.id) }, encoder: encoder.id },
    select: { id: true, embedding: true },
  });
  const existing = new Map(stored.map(row => [row.id, row.embedding]));
  const pending = pool.filter(c => !existing.has(c.id));
  if (pending.length > maxNewVectors) return;
  await checkRevision(db, scope);
  const [vector, ...encoded] = await encoder.encode([query, ...pending.map(c => c.text)], signal);
  signal.throwIfAborted();
  if (stored.some(row => row.embedding.length !== vector.length)) throw new Error('向量维度变化');
  if (pending.length) {
    await db.$transaction(pending.map((c, i) => db.knowledgeChunk.updateMany({
      where: { userId, id: c.id }, data: { encoder: encoder.id, embedding: encoded[i] },
    })));
    pending.forEach((c, i) => existing.set(c.id, encoded[i]));
  }
  for (const chunk of pool) chunk.vector = existing.get(chunk.id);
  return vector;
}

export async function searchKnowledge(db: PrismaClient, scope: Search, signal: AbortSignal, encoder?: Encoder) {
  await checkRevision(db, scope);
  const { userId, documentIds, query } = scope;
  const documents = await db.document.count({ where: { userId, ...(documentIds && { id: { in: documentIds } }) } });
  if (documentIds && documents !== documentIds.length) throw new OutdatedScope();
  await prepare(db, scope, signal);
  const { count, pool } = await candidates(db, scope, signal);
  let warning: string | undefined, vector: number[] | undefined;
  if (encoder && count) {
    try {
      if (count <= batch) vector = await enhance(db, scope, pool, encoder, signal);
      if (!vector) warning = '本次只使用本地检索。请缩小范围，每次语义增强最多编码 32 个新片段，范围不超过 1024 个片段。';
    } catch (error) {
      if (error instanceof OutdatedScope) throw error;
      signal.throwIfAborted();
      warning = '向量服务未能返回有效结果，已使用本地检索。';
    }
  }
  signal.throwIfAborted();
  const ranked = rank(query, pool, 12, vector);
  const sources = await loadHits(db, scope, ranked.map(hit => hit.id));
  return { revision: scope.revision, documents, chunks: count, denseUsed: !!vector, warning,
    hits: sources.map((source, i) => ({ ...source, ...ranked[i] })) };
}
