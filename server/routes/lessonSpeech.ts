import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { LessonHttpError, type createLessonService } from '../lessons/service.js';
import type { LessonVoice } from '../voice/lessonVoice.js';
import { attachLive, receiveSpeech } from './lessonLive.js';

type Service = ReturnType<typeof createLessonService>;
const params = z.object({
  id: z.uuid(), turn: z.coerce.number().int().positive(), cue: z.string().max(40),
});

function receive(socket: WebSocket, voice: LessonVoice, signal: AbortSignal) {
  return receiveSpeech(voice, signal, text => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'partial', text }));
  }, receiveFrame => socket.on('message', (data, binary) => {
    if (binary && Buffer.isBuffer(data)) receiveFrame(data);
    else receiveFrame(!binary && data.toString() === 'finish' ? 'finish' : Buffer.alloc(0));
  }));
}

export type AuthorizeSpeech = (req: IncomingMessage, id: string) => Promise<string | boolean>;
export function attachLessonSpeech(server: Server, service: Service, voice: LessonVoice,
  authorize: AuthorizeSpeech, archive: (userId: string, id: string) => Promise<void>) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false });
  server.on('upgrade', async (req, socket, head) => {
    const url = URL.parse(req.url ?? '', 'http://localhost');
    const match = url?.pathname.match(/^\/api\/lessons\/([^/]+)\/(speech|live)$/);
    const live = match?.[2] === 'live';
    const parsed = params.safeParse({ id: match?.[1], turn: live ? 1 : url?.searchParams.get('turn'),
      cue: live ? '' : url?.searchParams.get('cue') });
    const origin = URL.parse(req.headers.origin ?? '');
    if (!parsed.success || !origin || origin.host !== req.headers.host || !['http:', 'https:'].includes(origin.protocol)
      || (!live && voice.mode === 'unavailable')) {
      socket.destroy();
      return;
    }
    const { id, turn, cue } = parsed.data;
    const identity = await authorize(req, id).catch(() => false);
    if (!identity) { socket.destroy(); return; }
    if (socket.destroyed) return;
    sockets.handleUpgrade(req, socket, head, client => {
      if (live) {
        attachLive(client, id, service, voice, async () => await authorize(req, id) === identity,
          async () => { if (typeof identity === 'string') await archive(identity, id); });
        return;
      }
      const controller = new AbortController();
      const cancel = () => controller.abort();
      const timer = setTimeout(cancel, 35000);
      client.once('close', cancel);
      client.once('error', cancel);
      const complete = (type: 'final' | 'error', text: string) => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({ type, text }));
          client.close();
        }
      };
      void service.media(id, 'asr', turn, cue || null, controller.signal, (_, signal) => receive(client, voice, signal))
        .then(text => complete('final', text), error => complete('error', error instanceof LessonHttpError
          ? error.message : '语音识别失败，请检查网络或语音权限'))
        .finally(() => { clearTimeout(timer); cancel(); });
    });
  });
  server.once('close', () => sockets.close());
}
