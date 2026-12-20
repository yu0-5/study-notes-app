// @vitest-environment node
import express from 'express';
import { once } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { createPdfVisionRouter } from './pdfVision.js';
import { createArkVision } from '../models/arkVision.js';
import type { VisionProvider } from '../models/vision.js';
import { createStudyModels } from '../models/registry.js';
import { imageByteLimit } from '../../shared/vision.js';

const jpeg = new Uint8Array([255,216,255,224,1,2,255,217]);
const result = { blocks: [{ type: 'formula', text: '\\frac{a}{b}' }], uncertain: [] };
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach(cb => cb()); });
async function route(provider?: VisionProvider, ms?: number) {
  const app = express();
  app.use(createPdfVisionRouter(provider, ms));
  const server = app.listen(0, '127.0.0.1');
  cleanups.push(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('端口不可用');
  return (body = jpeg, signal?: AbortSignal) => fetch('http://127.0.0.1:' + addr.port + '/api/pdf/recognize',
    { method: 'POST', body, headers: { 'Content-Type': 'image/jpeg' }, signal });
}

it('方舟适配器仅提交单页，忽略推理字段，不向前端回传凭据', async () => {
  const provider = createArkVision({ apiKey: 'private-test-key' }, async (url, init) => {
    expect(url).toBe('https://ark.cn-beijing.volces.com/api/v3/chat/completions');
    const payload = JSON.parse(String(init?.body));
    expect(payload.model).toBe('doubao-seed-2-0-lite-260428');
    expect(payload.messages[0].content[1].image_url.url).toBe('data:image/jpeg;base64,' + Buffer.from(jpeg).toString('base64'));
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer private-test-key');
    return Response.json({ choices: [{ finish_reason: 'stop', message: { reasoning_content: 'hidden', content: JSON.stringify(result) } }] });
  });
  const send = await route(provider);
  expect(await (await send()).json()).toEqual(result);
});

it('拒绝非 JPEG、超大输入、缺少配置，离线演示即使有密钥也不调用云端', async () => {
  const models = await createStudyModels({ DEMO_MODE: '1', VISION_API_KEY: 'private-test-key' });
  expect(models.vision).toBeUndefined();
  const send = await route(models.vision);
  expect((await send(new Uint8Array(32))).status).toBe(400);
  expect((await send(new Uint8Array(imageByteLimit + 1))).status).toBe(413);
  expect((await send()).status).toBe(503);
});
it('拦截伪造分页、未知类型、截断响应与上游报错', async () => {
  const responses = [
    ...['bad\fpage','bad\0text'].map(text => ({ ...result, blocks: [{ type: 'text', text }] })),
    { ...result, blocks: [{ type: 'instruction', text: 'oops' }] },
    result,
  ].map((data, i) => Response.json({ choices: [{ finish_reason: i === 3 ? 'length' : 'stop', message: { content: JSON.stringify(data) } }] }));
  responses.push(new Response('private-test-key', { status: 401 }));
  const send = await route(createArkVision({ apiKey: 'private-test-key' }, async () => responses.shift()!));
  for (const code of [502,502,502,502,503]) {
    const response = await send();
    expect(response.status).toBe(code);
    expect(await response.text()).not.toContain('private-test-key');
  }
});
it('超时和断开会取消推理并释放独立识别锁', async () => {
  const signals: AbortSignal[] = [];
  const send = await route({ transcribe: async (_, signal) => {
    signals.push(signal);
    if (signals.length < 3) await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    return { blocks: [], uncertain: [] };
  } }, 500);
  const abort = new AbortController();
  const initial = send(jpeg,abort.signal).catch(() => undefined);
  await vi.waitFor(() => expect(signals.length).toBe(1));
  expect((await send()).status).toBe(409);
  abort.abort();
  await initial;
  await vi.waitFor(() => expect(signals[0].aborted).toBe(true));
  expect((await send()).status).toBe(504);
  expect((await send()).status).toBe(200);
});
