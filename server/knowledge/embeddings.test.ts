// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createEncoder } from './embeddings.js';

const config = { KNOWLEDGE_EMBEDDING_MODEL: 'fixture', KNOWLEDGE_EMBEDDING_URL: 'http://127.0.0.1:3210/v1/embeddings' };
const signal = new AbortController().signal;

it('未配置、演示模式和不安全的远程地址均禁用外部向量', () => {
  expect(createEncoder({})).toBeUndefined();
  expect(createEncoder({ ...config, DEMO_MODE: '1' })).toBeUndefined();
  expect(createEncoder({ ...config, KNOWLEDGE_EMBEDDING_URL: 'http://remote.invalid/v1' })).toBeUndefined();
});

it('只发送问题和片段，按序号重排，模型切换后使用新的缓存标识', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    data: [{ index: 1, embedding: [0, 2] }, { index: 0, embedding: [1, 0] }],
  }));
  const encoder = createEncoder(config, request)!;
  expect(await encoder.encode(['问题', '正文'], signal)).toEqual([[1, 0], [0, 2]]);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ model: 'fixture', input: ['问题', '正文'] });
  expect(createEncoder({ ...config, KNOWLEDGE_EMBEDDING_MODEL: 'other' })!.id).not.toBe(encoder.id);
});

it.each([
  [], [{ index: 1, embedding: [1] }], [{ index: 0, embedding: [0] }],
  [{ index: 0, embedding: [1] }, { index: 0, embedding: [2] }],
  [{ index: 0, embedding: [1] }, { index: 1, embedding: [1, 2] }],
])('拒绝不完整、非法和错位的批次 %#', async (...rows) => {
  const encoder = createEncoder(config, async () => Response.json({ data: rows }))!;
  await expect(encoder.encode(rows.length === 2 ? ['a', 'b'] : ['a'], signal)).rejects.toThrow();
});

it('取消或超过批次上限时不产生额外请求', async () => {
  const request = vi.fn<typeof fetch>();
  const encoder = createEncoder(config, request)!;
  await expect(encoder.encode(['x'], AbortSignal.abort())).rejects.toThrow();
  await expect(encoder.encode(Array(34).fill('x'), signal)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
