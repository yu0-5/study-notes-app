import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { frameBytes, maxPcmBytes, microphoneRate, wavFromPcm } from '../../shared/lessonAudio.js';
import { LessonHttpError, type createLessonService } from '../lessons/service.js';
import type { LessonVoice } from '../voice/lessonVoice.js';

type Service = ReturnType<typeof createLessonService>;
const params = z.object({
  id: z.uuid(), turn: z.coerce.number().int().positive(), cue: z.string().max(40),
});

function receive(socket: WebSocket, voice: LessonVoice, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    let size = 0;
    let ended = false;
    const buffers: Buffer[] = [];
    const stream = voice.stream?.(signal, text => {
      if (!signal.aborted && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'partial', text }));
      }
    });
    stream?.result.then(text => {
      if (!ended) reject(new Error('识别提前结束'));
      else resolve(text);
    }, reject);
    signal.addEventListener('abort', () => reject(new Error('语音已取消')), { once: true });
    socket.on('message', (data, binary) => {
      if (ended || signal.aborted) return;
      if (binary && Buffer.isBuffer(data) && data.length && data.length % 2 === 0 && size + data.length <= maxPcmBytes) {
        size += data.length;
        if (stream) stream.write(data);
        else buffers.push(data);
        return;
      }
      ended = true;
      if (binary || !size || data.toString() !== 'finish') {
        reject(new LessonHttpError(400, '录音格式或时长无效'));
        return;
      }
      if (stream) stream.finish();
      else {
        const wav = Buffer.from(wavFromPcm(Buffer.concat(buffers), microphoneRate));
        voice.transcribe(wav, signal).then(resolve, reject);
      }
    });
  });
}

// Each socket belongs to one already interrupted turn. The normal lesson actions
// still decide whether a final transcript is a question or an answer.
export type AuthorizeSpeech = (req: IncomingMessage, id: string) => Promise<boolean>;
export function attachLessonSpeech(server: Server, service: Service, voice: LessonVoice, authorize?: AuthorizeSpeech) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: frameBytes, perMessageDeflate: false });
  server.on('upgrade', async (req, socket, head) => {
    const url = URL.parse(req.url ?? '', 'http://localhost');
    const match = url?.pathname.match(/^\/api\/lessons\/([^/]+)\/speech$/);
    const parsed = params.safeParse({ id: match?.[1], turn: url?.searchParams.get('turn'), cue: url?.searchParams.get('cue') });
    const origin = URL.parse(req.headers.origin ?? '');
    if (!parsed.success || !origin || origin.host !== req.headers.host || !['http:', 'https:'].includes(origin.protocol)
      || voice.mode === 'unavailable') {
      socket.destroy();
      return;
    }
    const { id, turn, cue } = parsed.data;
    if (authorize && !await authorize(req, id).catch(() => false)) { socket.destroy(); return; }
    if (socket.destroyed) return;
    sockets.handleUpgrade(req, socket, head, client => {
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
