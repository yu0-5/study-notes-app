import { WebSocket } from 'ws';
import { z } from 'zod';
import type { LessonAction } from '../../shared/lesson.js';
import { frameBytes, lessonSentences, maxPcmBytes, microphoneRate, spokenNarration, wavFromPcm } from '../../shared/lessonAudio.js';
import { liveClientSchema, packAudio, unpackAudio, type LiveClientMessage, type LiveServerMessage } from '../../shared/lessonLive.js';
import { LessonHttpError, type createLessonService } from '../lessons/service.js';
import { streamSentence, type LessonVoice } from '../voice/lessonVoice.js';

type Service = ReturnType<typeof createLessonService>;
type Receiver = (frame: Buffer | 'finish') => void;
type MediaRequest = Extract<LiveClientMessage, { type: 'asr.start' | 'tts.start' }>;
type Stream = { controller: AbortController; seq: number; receive?: Receiver };

// Both endpoints enforce identical limits before sending microphone data upstream.
export function receiveSpeech(voice: LessonVoice, signal: AbortSignal, partial: (text: string) => void,
  register: (receive: Receiver) => void) {
  return new Promise<string>((resolve, reject) => {
    let size = 0;
    let ended = false;
    const buffers: Buffer[] = [];
    const stream = voice.stream?.(signal, text => { if (!signal.aborted) partial(text.slice(0, 1200)); });
    stream?.result.then(text => {
      if (!ended) reject(new Error('识别提前结束'));
      else resolve(text);
    }, reject);
    signal.addEventListener('abort', () => reject(new Error('语音已取消')), { once: true });
    register(frame => {
      if (ended || signal.aborted) return;
      try {
        if (frame === 'finish' && size) {
          ended = true;
          if (stream) stream.finish();
          else voice.transcribe(Buffer.from(wavFromPcm(Buffer.concat(buffers), microphoneRate)), signal).then(resolve, reject);
        } else if (Buffer.isBuffer(frame) && frame.length && frame.length <= frameBytes &&
          frame.length % 2 === 0 && size + frame.length <= maxPcmBytes) {
          size += frame.length;
          if (stream) stream.write(frame);
          else buffers.push(frame);
        } else throw new LessonHttpError(400, '录音格式或时长无效');
      } catch (error) { ended = true; reject(error); }
    });
  });
}

function messageFor(error: unknown, fallback: string) {
  if (error instanceof LessonHttpError) return error.message.slice(0, 260);
  if (error instanceof SyntaxError) return '导师未能生成完整内容，进度没有改变，请重试。';
  if (error instanceof z.ZodError) return '课堂内容校验失败，请重试或缩小学习范围';
  return fallback;
}

export function attachLive(socket: WebSocket, id: string, service: Service, voice: LessonVoice,
  authorize: () => Promise<boolean>, archive: () => Promise<void>) {
  const closed = new AbortController();
  const streams = new Map<number, Stream>();
  let lastStream = 0;
  let alive = true;
  const heartbeat = setInterval(() => {
    if (!alive) return socket.terminate();
    alive = false;
    if (socket.readyState === WebSocket.OPEN) socket.ping();
  }, 15000).unref();
  socket.on('pong', () => { alive = true; });
  function cleanup() {
    clearInterval(heartbeat);
    closed.abort();
    streams.clear();
  }
  socket.once('close', cleanup);
  socket.once('error', cleanup);
  function send(event: LiveServerMessage | ArrayBuffer) {
    if (closed.signal.aborted || socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 1024 * 1024) {
      cleanup();
      socket.terminate();
      return;
    }
    socket.send(event instanceof ArrayBuffer ? event : JSON.stringify(event));
  }
  try { send({ type: 'snapshot', lesson: service.read(id) }); }
  catch { socket.close(1008, '课堂无法访问'); return; }

  async function action(envelope: LessonAction) {
    const { actionId, turn } = envelope;
    const clock = AbortSignal.timeout(60000);
    const signal = AbortSignal.any([closed.signal, clock]);
    let index = 0;
    try {
      const lesson = await service.send(id, envelope, signal, envelope.action.type === 'ask' ? cue => {
        send({ type: 'sentence', actionId, turn: turn + 1, index: index++, cue });
      } : undefined);
      // The graph has already committed the turn. A history failure must not trigger a model retry.
      if (lesson.revision > 1) {
        try { await archive(); }
        catch {
          send({ type: 'snapshot', actionId, lesson, warning: '本次课堂进度尚未保存，刷新或关闭页面可能丢失进度。' });
          return;
        }
      }
      send({ type: 'snapshot', actionId, lesson });
    } catch (error) {
      send({ type: 'error', actionId, message: clock.aborted ? '课堂请求超时，请重试' : messageFor(error, '课堂请求失败，请重试') });
    }
  }

  async function media(request: MediaRequest) {
    const { streamId, turn, cueId } = request;
    const mode = request.type === 'tts.start' ? 'tts' : 'asr';
    const stream: Stream = { controller: new AbortController(), seq: 0 };
    streams.set(streamId, stream);
    const signal = AbortSignal.any([closed.signal, stream.controller.signal, AbortSignal.timeout(35000)]);
    try {
      if (voice.mode === 'unavailable') throw new LessonHttpError(503, '语音服务尚未配置');
      const result = await service.media(id, mode, turn, cueId, signal, async (cue, inner) => {
        if (request.type === 'asr.start') {
          return receiveSpeech(voice, inner, text => send({ type: 'asr.partial', streamId, text }),
            receive => { stream.receive = receive; });
        }
        const text = cue && lessonSentences(cue)[request.index];
        if (!text) throw new LessonHttpError(400, '课堂讲稿中没有该句');
        await streamSentence(voice, spokenNarration(text), inner, (pcm, rate) => {
          if (inner.aborted || !streams.has(streamId)) return;
          for (let offset = 0; offset < pcm.length; offset += frameBytes) {
            send(packAudio(streamId, stream.seq++, rate, pcm.subarray(offset, offset + frameBytes)));
          }
        });
        if (!stream.seq) throw new LessonHttpError(502, '语音合成没有返回音频');
      });
      if (signal.aborted) return;
      if (result === undefined) send({ type: 'tts.end', streamId });
      else send({ type: 'asr.final', streamId, text: result.slice(0, 1200) });
    } catch (error) {
      if (!stream.controller.signal.aborted) send({ type: 'error', streamId,
        message: messageFor(error, mode === 'tts' ? '语音合成失败，请改用文字讲解' : '语音识别失败，请改用文字输入') });
    } finally {
      streams.delete(streamId);
      stream.controller.abort();
    }
  }

  function audio(bytes: Buffer) {
    const { streamId, seq, rate, pcm } = unpackAudio(bytes);
    const stream = streams.get(streamId);
    if (!stream?.receive) return;
    if (seq !== stream.seq++ || rate !== microphoneRate) {
      stream.controller.abort();
      streams.delete(streamId);
      send({ type: 'error', streamId, message: '录音顺序或采样率无效' });
    } else stream.receive(Buffer.from(pcm));
  }

  async function dispatch(bytes: Buffer, binary: boolean) {
    if (closed.signal.aborted) return;
    if (binary) return audio(bytes);
    const message = liveClientSchema.parse(JSON.parse(bytes.toString()));
    switch (message.type) {
      case 'ping': return send({ type: 'pong' });
      case 'cancel':
        streams.get(message.streamId)?.controller.abort();
        streams.delete(message.streamId);
        return;
      case 'asr.finish': return streams.get(message.streamId)?.receive?.('finish');
    }
    if (!await authorize()) throw new Error('请重新登录');
    if (closed.signal.aborted) return;
    if (message.type === 'action') return void action(message.envelope);
    if (message.streamId <= lastStream) throw new Error('语音编号无效');
    lastStream = message.streamId;
    void media(message);
  }

  // Serialize authorization and dispatch only. Model and audio jobs must remain interruptible.
  let pending = 0;
  let queue = Promise.resolve();
  socket.on('message', (data, binary) => {
    if (closed.signal.aborted) return;
    if (!Buffer.isBuffer(data) || ++pending > 96) {
      cleanup();
      socket.close(1008, '课堂请求过多');
      return;
    }
    queue = queue.then(() => dispatch(data, binary)).catch(() => {
      cleanup();
      socket.close(1008, '课堂请求无效或登录已过期');
    }).finally(() => { pending--; });
  });
}
