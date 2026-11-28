// @vitest-environment node
import express, { type ErrorRequestHandler } from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { jsonBodyParser } from './jsonBody.js';
import { generationInputSchema } from '../validators/generationInput.js';

it('实际 HTTP 接受超过旧 256 KiB 的合法快照，仍拒绝超过 512 KiB 的请求', async () => {
  const app = express();
  app.use(jsonBodyParser);
  app.post('/validate', (request, response) => {
    const result = generationInputSchema.safeParse(request.body);
    response.status(result.success ? 200 : 400).json({ success: result.success });
  });
  const handleError: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) { next(error); return; }
    response.status(error.status ?? 500).json({ message: error.message });
  };
  app.use(handleError);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/validate`;
    const sourceText = '\u0001'.repeat(49_999) + '字';
    const input = {
      requestId: '550e8400-e29b-41d4-a716-446655440000', documentId: 'a', documentTitle: '资料',
      sourceText, characterCount: 50_000, createdAt: '2026-11-24T00:00:00.000Z',
      preferences: { goal: 'understand', level: 'beginner', detail: 'concise' },
      range: { documentId: 'a', mode: 'whole', start: 0, end: sourceText.length },
    };
    const body = JSON.stringify(input);
    expect(Buffer.byteLength(body)).toBeGreaterThan(256 * 1024);
    const post = (body: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect((await post(body)).status).toBe(200);
    expect((await post(JSON.stringify({
      ...input, sourceText: '字'.repeat(50_001), characterCount: 50_001,
      range: { ...input.range, end: 50_001 },
    }))).status).toBe(400);
    expect((await post(JSON.stringify({ sourceText: 'a'.repeat(512 * 1024) }))).status).toBe(413);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
