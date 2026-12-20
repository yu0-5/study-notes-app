import express, { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { agentRequestSchema } from '../../shared/agent.js';
import { lessonActionSchema } from '../../shared/lesson.js';
import { maxRecordingSeconds, microphoneRate } from '../../shared/lessonAudio.js';
import { createLessonService, LessonHttpError } from '../lessons/service.js';
import type { LessonModel } from '../lessons/model.js';
import type { LessonVoice } from '../voice/lessonVoice.js';
import { attachLessonSpeech } from './lessonSpeech.js';
import type { Server } from 'node:http';

const mediaQuery = z.object({ turn: z.coerce.number().int().positive(), cue: z.string().max(40).default('') });
const maxWavBytes = 44 + microphoneRate * maxRecordingSeconds * 2;
const wavBody = express.raw({ type: 'audio/wav', limit: maxWavBytes });

function validWav(wav: unknown): wav is Buffer {
  return Buffer.isBuffer(wav) && wav.length > 44 && wav.length <= maxWavBytes && wav.length % 2 === 0
    && wav.toString('ascii', 0, 4) === 'RIFF' && wav.toString('ascii', 8, 16) === 'WAVEfmt '
    && wav.readUInt32LE(4) === wav.length - 8 && wav.readUInt32LE(16) === 16
    && wav.readUInt16LE(20) === 1 && wav.readUInt16LE(22) === 1
    && wav.readUInt32LE(24) === microphoneRate && wav.readUInt16LE(34) === 16
    && wav.toString('ascii', 36, 40) === 'data' && wav.readUInt32LE(40) === wav.length - 44;
}

function endpoint(handle: (req: Request, res: Response, signal: AbortSignal) => Promise<void>, timeoutMs = 60000) {
  return async (req: Request, res: Response) => {
    const controller = new AbortController();
    const clock = AbortSignal.timeout(timeoutMs);
    const disconnected = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', disconnected);
    res.setHeader('Cache-Control', 'no-store');
    try { await handle(req, res, AbortSignal.any([clock, controller.signal])); }
    catch (error) {
      if (res.destroyed) return;
      const status = error instanceof LessonHttpError ? error.status : clock.aborted ? 504 : 502;
      const message = clock.aborted ? '课堂请求超时，请重试' : error instanceof z.ZodError
        ? '课堂内容校验失败，请重试或缩小学习范围' : error instanceof Error ? error.message : '课堂请求失败';
      res.status(status).json({ message: message.slice(0, 260) });
    } finally { res.off('close', disconnected); }
  };
}

export function createLessonRouter({ model, voice, acquire }: {
  model: LessonModel; voice: LessonVoice; acquire: () => (() => void) | null;
}) {
  const router = Router();
  const service = createLessonService(model, acquire, voice.mode);
  const id = (req: Request) => z.uuid().parse(req.params.id);
  const guardId = (req: Request) => {
    try { return id(req); } catch { throw new LessonHttpError(404, '课堂无法访问'); }
  };
  router.post('/api/lessons', endpoint(async (req, res, signal) => {
    const input = agentRequestSchema.safeParse(req.body);
    if (!input.success) throw new LessonHttpError(400, input.error.issues[0]?.message ?? '开课范围无效');
    res.status(201).json(await service.start(input.data, signal));
  }));
  router.get('/api/lessons/:id', endpoint(async (req, res) => { res.json(service.read(guardId(req))); }));
  router.post('/api/lessons/:id/actions', endpoint(async (req, res, signal) => {
    const input = lessonActionSchema.safeParse(req.body);
    if (!input.success) throw new LessonHttpError(400, '课堂动作无效');
    res.json(await service.send(guardId(req), input.data, signal));
  }));
  router.get('/api/lessons/:id/audio', endpoint(async (req, res, signal) => {
    if (voice.mode === 'unavailable') throw new LessonHttpError(503, '语音服务尚未配置');
    const query = mediaQuery.safeParse(req.query);
    if (!query.success) throw new LessonHttpError(400, '缺少有效的语音回合');
    const { turn, cue } = query.data;
    const wav = await service.media(guardId(req), 'tts', turn, cue || null, signal,
      (current, inner) => voice.synthesize(current!.narration, inner));
    res.type('audio/wav').send(wav);
  }, 30000));
  router.post('/api/lessons/:id/transcript', wavBody, endpoint(async (req, res, signal) => {
    if (voice.mode === 'unavailable') throw new LessonHttpError(503, '语音服务尚未配置');
    const query = mediaQuery.safeParse(req.query);
    const audio: unknown = req.body;
    if (!query.success || !validWav(audio)) throw new LessonHttpError(400, '录音格式或回合无效');
    const { turn, cue } = query.data;
    const text = await service.media(guardId(req), 'asr', turn, cue || null, signal, (_current, inner) => voice.transcribe(audio, inner));
    res.json({ text });
  }, 23000));
  return Object.assign(router, { attachSpeech: (server: Server) => attachLessonSpeech(server, service, voice) });
}
