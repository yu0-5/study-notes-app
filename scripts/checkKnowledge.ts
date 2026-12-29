import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import type { Page } from 'playwright-core';
import type { KnowledgeResult } from '../shared/knowledge.js';
import { searchKnowledge } from '../server/repositories/knowledge.js';
import type { Encoder } from '../server/knowledge/embeddings.js';

// 由 checkCloud 在独立账号与验收库中调用，只使用合成资料。
export async function checkKnowledge(a: Page, base: string, db: PrismaClient,
  headers: Record<string, string>, foreignHeaders: Record<string, string>) {
  const userId = headers['X-Study-User'];
  const workspace = async () => (await a.request.get(base + '/api/workspace', { headers })).json();
  const current = await workspace();
  const pdf = current.documents[0];
  const first = { id: 'handout', format: 'markdown', title: '回归分析讲义',
    content: '# 参数估计\r\n最小二乘法通过最小化残差平方和来估计系数。\r\n## 估计条件\r\n解释变量不能完全共线。' };
  const other = { id: 'example', format: 'text', title: '建模练习',
    content: 'OLS 估计依赖于设计矩阵的列满秩条件。' };
  const longer = { id: 'long', format: 'text', title: '统计学附录', content: '附录正文。'.repeat(11200) + '尾部标识 endOfLongSource' };
  const docs = [pdf, first, other, longer];
  const save = async (revision: number, documents: unknown[], notes = {}) => {
    const saved = await a.request.put(base + '/api/workspace', { headers, data: { revision, documents, notes } });
    assert.equal(saved.status(), 200);
    return (await saved.json()).revision as number;
  };
  let revision = await save(current.revision, docs);
  const post = (path: string, body: object) => a.request.post(base + '/api/knowledge/' + path,
    { headers, data: { query: 'OLS', revision, ...body } });
  const search = async (body: object = {}): Promise<KnowledgeResult> => {
    const result = await post('search', body);
    assert.equal(result.status(), 200);
    return result.json();
  };
  const [initial, same] = await Promise.all([search(), search()]);
  assert.deepEqual(initial, same);
  assert.equal(initial.answerMode, 'demo');
  assert.equal(initial.denseAvailable, false);
  assert.equal(initial.documents, docs.length);
  assert.deepEqual(new Set(initial.hits.map(h => h.documentId)), new Set([first.id, other.id]));
  assert.equal(await db.knowledgeChunk.count({ where: { userId } }), initial.chunks);
  assert.equal((await search({ query: 'endOfLongSource' })).hits[0].documentId, longer.id);
  assert.equal((await search({ documentIds: [first.id] })).hits.length, 1);
  assert.equal((await search({ query: '绝对零度' })).hits.length, 0);
  assert.equal((await post('search', { documentIds: [] })).status(), 400);
  assert.equal((await post('search', { userId: 'foreign' })).status(), 400);
  assert.equal((await post('search', { dense: true })).status(), 400);
  const ids = initial.hits.map(h => h.id);
  assert.equal((await post('answer', { ids, text: '伪造证据' })).status(), 400);
  assert.equal((await post('answer', { ids: [ids[0], ids[0]] })).status(), 400);
  for (const [route, data] of [['search', { documentIds: [first.id] }], ['answer', { ids }]] as const) {
    const forbidden = await fetch(base + '/api/knowledge/' + route, { method: 'POST',
      headers: { ...foreignHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data, query: 'OLS', revision: 0 }) });
    assert.equal(forbidden.status, 409);
    assert.ok(!(await forbidden.text()).includes('最小二乘'));
  }
  console.log('PASS concurrent indexing, scoped and long-document searches, forged sources and account isolation');

  const batches: number[] = [];
  const fake: Encoder = { id: 'synthetic', encode: async texts => {
    batches.push(texts.length);
    return texts.map(text => text.includes('共线') ? [0, 1] : [1, 0]);
  } };
  const scope = { userId, revision, query: 'OLS', documentIds: [first.id, other.id] };
  const signal = new AbortController().signal;
  const dense = await searchKnowledge(db, scope, signal, fake);
  assert.ok(dense.denseUsed && dense.hits.length);
  await searchKnowledge(db, scope, signal, fake);
  assert.deepEqual(batches, [dense.chunks + 1, 1]);
  const fallback = await searchKnowledge(db, scope, signal, { ...fake, encode: async () => { throw Error('fixture'); } });
  assert.ok(fallback.warning && !fallback.denseUsed && fallback.hits.length);
  const limited = await searchKnowledge(db, { ...scope, documentIds: [longer.id] }, signal, fake);
  assert.ok(limited.warning && !limited.denseUsed && batches.length === 2);
  console.log('PASS PostgreSQL vector roundtrip, encoder cache, batch budget and offline fallback');

  const button = (name: string) => a.getByRole('button', { name, exact: true });
  await a.reload();
  await button('检索原文').click();
  const find = async (query: string) => {
    await a.getByLabel('检索问题').fill(query);
    const response = a.waitForResponse(r => r.url().endsWith('/api/knowledge/search'));
    await button('检索').click();
    assert.equal((await response).status(), 200);
  };
  await find('x_i');
  const item = a.locator('.knowledge-hit').first();
  await item.getByText(/第 3 页/).first().waitFor();
  await item.getByRole('button', { name: '讲解这段' }).click();
  assert((await a.locator('#lesson-goal').inputValue()).includes('x_i'));
  await a.locator('.lesson-source-scope').filter({ hasText: '起始页 3' }).waitFor();
  await button('检索原文').click();
  await item.getByRole('button', { name: '查看原文' }).click();
  await a.locator('canvas[aria-label="PDF 第 3 页"]').waitFor();
  await button('检索原文').click();
  await find('OLS');
  await button('根据所选片段回答').click();
  await a.locator('.knowledge-point').nth(1).waitFor();
  for (const width of [1440, 390]) {
    await a.setViewportSize({ width, height: 920 });
    await a.locator('.knowledge-answer').waitFor();
    assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      document.querySelector('.knowledge-page')!.scrollWidth <= innerWidth + 1));
    if (process.env.STUDY_CHECK_PREVIEW === '1') {
      await a.screenshot({ path: '.study-data/test/knowledge-' + width + '.png' });
    }
  }
  await a.setViewportSize({ width: 1360, height: 900 });
  await a.locator('.knowledge-point button').filter({ hasText: other.title }).click();
  await a.locator('.reader-content mark').filter({ hasText: 'OLS' }).waitFor();
  await button('检索原文').click();
  await a.getByLabel('笔记所属资料').selectOption(first.id);
  const synced = a.waitForResponse(r => r.url().endsWith('/api/workspace/notes') && r.request().method() === 'PATCH');
  await a.locator('.knowledge-answer').getByRole('button', { name: '加入笔记', exact: true }).click();
  assert.equal((await synced).status(), 200);
  const next = await workspace();
  assert.ok(next.notes[first.id].includes(first.title) && next.notes[first.id].includes(other.title));
  assert.equal((await post('answer', { ids })).status(), 409);
  console.log('PASS browser search, PDF page 3, cross-document cited answer, text highlight and synced note');

  revision = await save(next.revision, docs.map(d => d === first ? { ...first, title: '已更名' } : d), next.notes);
  assert.equal((await search()).hits.find(h => h.documentId === first.id)?.title, '已更名');
  assert.equal(await db.knowledgeChunk.count({ where: { userId, encoder: fake.id } }), dense.chunks);
  revision = await save(revision, [{ ...first, content: '更新后的资料只讨论解析几何。' }]);
  assert.equal((await post('answer', { ids })).status(), 409);
  assert.equal(await db.knowledgeChunk.count({ where: { userId } }), 0);
  assert.equal((await search()).hits.length, 0);
  assert.equal((await search({ query: '解析几何' })).hits[0].documentId, first.id);
  const large = { ...longer, content: 'abc '.repeat(185000) + 'lastBatchMarker' };
  revision = await save(revision, [large]);
  const last = await search({ query: 'lastBatchMarker' });
  assert.ok(last.chunks > 1024 && last.hits[0].text.endsWith('lastBatchMarker'));
  const wide = await searchKnowledge(db, { userId, revision, query: 'lastBatchMarker' }, signal, fake);
  assert.ok(!wide.denseUsed && wide.warning && batches.length === 2);
  assert.equal(wide.hits[0].id, last.hits[0].id);
  await save(revision, []);
  assert.equal(await db.knowledgeChunk.count({ where: { userId } }), 0);
  console.log('PASS rename and note preserve index, stale answer rejection, edit invalidation, multi-batch recall and deletion cascade');
}
