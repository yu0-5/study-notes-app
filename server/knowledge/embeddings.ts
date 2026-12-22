import { createHash } from 'node:crypto';
import { z } from 'zod';

export type Encoder = {
  id: string;
  encode: (texts: string[], signal: AbortSignal) => Promise<number[][]>;
};
export const maxNewVectors = 32;
const output = z.object({
  data: z.array(z.object({
    index: z.int().nonnegative(),
    embedding: z.array(z.number().min(-1e10).max(1e10)).min(1).max(4096),
  })).max(maxNewVectors + 1),
});

// 配置只来自服务端，不接收客户端指定的地址、凭据或模型。
export function createEncoder(env: NodeJS.ProcessEnv, request = fetch): Encoder | undefined {
  const endpoint = env.KNOWLEDGE_EMBEDDING_URL?.trim();
  const model = env.KNOWLEDGE_EMBEDDING_MODEL?.trim();
  const key = env.KNOWLEDGE_EMBEDDING_KEY?.trim();
  if (env.DEMO_MODE === '1' || !endpoint || !model) return;
  const url = URL.parse(endpoint);
  if (!url || url.username || url.password || url.search || url.hash) return;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return;
  return {
    id: createHash('sha256').update(JSON.stringify([url.href, model])).digest('hex'),
    async encode(texts, signal) {
      if (!texts.length || texts.length > maxNewVectors + 1) throw new Error('向量批次超过限制');
      signal.throwIfAborted();
      const response = await request(url.href, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
        headers: { 'Content-Type': 'application/json', ...(key && { Authorization: 'Bearer ' + key }) },
        body: JSON.stringify({ model, input: texts }),
      });
      if (!response.ok) throw new Error('向量服务请求未完成');
      const { data } = output.parse(await response.json());
      const rows = data.sort((a, b) => a.index - b.index);
      if (rows.length !== texts.length || rows.some(({ index, embedding }, i) =>
        index !== i || embedding.length !== rows[0].embedding.length || !embedding.some(v => Math.fround(v) !== 0))) {
        throw new Error('向量结果不完整');
      }
      return rows.map(row => row.embedding.map(Math.fround));
    },
  };
}
