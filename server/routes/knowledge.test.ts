// @vitest-environment node
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { PrismaClient } from '@prisma/client';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { knowledgeRouter } from './knowledge.js';
import { searchKnowledge } from '../repositories/knowledge.js';

vi.mock('../repositories/knowledge.js', async original => ({
  ...await original<typeof import('../repositories/knowledge.js')>(), searchKnowledge: vi.fn(),
}));

it('并发增强只允许一批编码，普通检索仍可用，失败后释放模型锁', async () => {
  const app = express();
  app.use(express.json());
  let busy = false;
  const acquire = () => {
    if (busy) return null;
    busy = true;
    return () => { busy = false; };
  };
  const search = vi.mocked(searchKnowledge);
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  search.mockImplementation(async (_db, _scope, _signal, encoder) => {
    if (encoder && search.mock.calls.length === 1) await waiting;
    return { hits: [], documents: 0, revision: 1, chunks: 0, denseUsed: !!encoder, warning: undefined };
  });
  app.use(knowledgeRouter({} as PrismaClient, acquire, {
    KNOWLEDGE_EMBEDDING_URL: 'https://test.invalid/v1/embeddings', KNOWLEDGE_EMBEDDING_MODEL: 'mock',
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/knowledge/search';
  const run = (dense: boolean) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 1, query: 'RAG', dense }) });
  try {
    const first = run(true);
    await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    const second = await run(true);
    resume();
    expect((await first).status).toBe(200);
    expect(second.status).toBe(409);
    expect(search).toHaveBeenCalledTimes(1);
    busy = true;
    expect((await run(false)).status).toBe(200);
    expect(busy).toBe(true);
    busy = false;
    search.mockRejectedValueOnce(new Error('fixture'));
    expect((await run(true)).status).toBe(503);
    expect(busy).toBe(false);
  } finally { resume(); server.closeAllConnections(); server.close(); }
});
