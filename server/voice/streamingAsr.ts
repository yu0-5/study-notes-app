import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import WebSocket from 'ws';
import { z } from 'zod';
import { microphoneRate } from '../../shared/lessonAudio.js';

export const streamingProfile = 'volc.seedasr.sauc.duration';
export type Recognition = {
  write: (pcm: Buffer) => void;
  finish: () => void;
  result: Promise<string>;
};
export type StartRecognition = (signal: AbortSignal, partial: (text: string) => void) => Recognition;

// Volcengine v3. No sequence field on requests. Bit 1 of the flags marks the last packet.
function packet(type: number, data: Buffer) {
  const payload = gzipSync(data);
  const header = Buffer.from([0x11, type, type === 0x10 ? 0x11 : 0x01, 0, 0, 0, 0, 0]);
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

const response = z.object({ result: z.object({ text: z.string().optional() }).optional() });
export function decodeRecognition(frame: Buffer) {
  const type = frame[1] >> 4;
  const flags = frame[1] & 15;
  const compression = frame[2] & 15;
  let offset = (frame[0] & 15) * 4;
  if (frame[0] >> 4 !== 1 || offset < 4 || frame.length < offset + 4) throw new Error('语音响应头异常');
  if (type === 15) {
    const code = frame.readUInt32BE(offset);
    if (code === 45000002 || code === 20000003) return { final: true, text: '' };
    throw new Error('流式识别服务返回错误 ' + code);
  }
  if (flags & 1) offset += 4;
  if (type !== 9 || flags > 3 || frame[2] >> 4 !== 1 || compression > 1
    || frame.length < offset + 4 || frame.readUInt32BE(offset) !== frame.length - offset - 4) {
    throw new Error('语音响应帧异常');
  }
  const payload = frame.subarray(offset + 4);
  const body = compression ? gunzipSync(payload, { maxOutputLength: 256 * 1024 }) : payload;
  const { result } = response.parse(JSON.parse(body.toString('utf8')));
  return { final: Boolean(flags & 2), text: (result?.text ?? '').trim().slice(0, 1200) };
}

export function createStreamingAsr(key: string, resource: string): StartRecognition {
  return (signal, partial) => {
    signal.throwIfAborted();
    const upstream = new WebSocket('wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async', {
      handshakeTimeout: 6000, maxPayload: 256 * 1024, perMessageDeflate: false,
      headers: { 'X-Api-Key': key, 'X-Api-Resource-Id': resource, 'X-Api-Connect-Id': randomUUID(),
        'X-Api-Request-Id': randomUUID(), 'X-Api-Sequence': '-1' },
    });
    const queue: Buffer[] = [];
    let finished = false;
    let settled = false;
    const send = (data: Buffer) => {
      if (settled) return;
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data);
      else queue.push(data);
    };
    const result = new Promise<string>((resolve, reject) => {
      function settle(error?: Error, text = '') {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', abort);
        queue.length = 0;
        upstream.terminate();
        if (error) reject(error);
        else resolve(text);
      }
      function abort() { settle(new Error('语音识别已取消')); }
      signal.addEventListener('abort', abort, { once: true });
      upstream.on('error', () => settle(new Error('流式语音识别连接失败')));
      upstream.once('unexpected-response', (_req, res) => {
        res.resume();
        settle(new Error(res.statusCode === 403 ? '未授权豆包流式语音识别 2.0 小时版' : '无法连接流式识别服务'));
      });
      upstream.once('close', () => settle(new Error('语音识别连接提前结束')));
      upstream.once('open', () => {
        if (settled) return;
        upstream.send(packet(0x10, Buffer.from(JSON.stringify({
          user: { uid: 'studynotes-lesson' },
          audio: { format: 'pcm', codec: 'raw', rate: microphoneRate, bits: 16, channel: 1 },
          request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true, result_type: 'full' },
        }))));
        for (const data of queue.splice(0)) upstream.send(data);
      });
      upstream.on('message', (data, binary) => {
        if (settled) return;
        try {
          if (!binary || !Buffer.isBuffer(data)) throw new Error();
          const { final, text } = decodeRecognition(data);
          if (final) settle(undefined, text);
          else if (text) partial(text);
        } catch { settle(new Error('流式识别未返回有效结果')); }
      });
    });
    return {
      result,
      write(pcm) { if (!finished) send(packet(0x20, pcm)); },
      finish() {
        if (finished) return;
        finished = true;
        send(packet(0x22, Buffer.alloc(0)));
      },
    };
  };
}
