import type { LearningHistory } from '../repositories/history.js';
import express, { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { agentRequestSchema } from '../../shared/agent.js';
import { lessonActionSchema } from '../../shared/lesson.js';
import { maxRecordingSeconds, microphoneRate, spokenNarration } from '../../shared/lessonAudio.js';
import { createLessonService, LessonHttpError } from '../lessons/service.js';
import type { LessonModel } from '../lessons/model.js';
import type { LessonVoice } from '../voice/lessonVoice.js';
import { attachLessonSpeech, type AuthorizeSpeech } from './lessonSpeech.js';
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
      const message = clock.aborted ? '课堂请求超时，请重试' : error instanceof SyntaxError
        ? '导师未能生成完整内容，进度没有改变，请重试。' : error instanceof z.ZodError
        ? '课堂内容校验失败，请重试或缩小学习范围' : error instanceof Error ? error.message : '课堂请求失败';
      res.status(status).json({ message: message.slice(0, 260) });
    } finally { res.off('close', disconnected); }
  };
}

export function createLessonRouter({ model, voice, acquire, history, authorize }: {
  history?: LearningHistory; authorize?: AuthorizeSpeech;
  model: LessonModel; voice: LessonVoice; acquire: () => (() => void) | null;
}) {
  const router = Router();
  const service = createLessonService(model, acquire, voice.mode);
  async function archive(userId: string, id: string) {
    if (!history) return;
    const { revision, input, lesson } = service.checkpoint(id);
    try { await history.lesson(userId, id, revision, { input, lesson }); }
    catch { throw new LessonHttpError(503, '课堂记录保存失败，请重试'); }
  }
  const id = (req: Request) => z.uuid().parse(req.params.id);
  const guardId = (req: Request) => {
    try { return id(req); } catch { throw new LessonHttpError(404, '课堂无法访问'); }
  };
  router.post('/api/lessons', endpoint(async (req, res, signal) => {
    const input = agentRequestSchema.safeParse(req.body);
    if (!input.success) throw new LessonHttpError(400, input.error.issues[0]?.message ?? '开课范围无效');
    if (history && !await history.hasSources(res.locals.userId, input.data).catch(() => false)) {
      throw new LessonHttpError(409, '资料已删除或尚未同步，请刷新工作区');
    }
    const lesson = await service.start(input.data, signal);
    await archive(res.locals.userId, lesson.lessonId);
    res.status(201).json(lesson);
  }));
  if (history) router.post('/api/lessons/:id/reopen', endpoint(async (req, res, signal) => {
    const saved = await history.checkpoint(res.locals.userId, guardId(req));
    if (!saved || saved.lesson.phase === 'completed') throw new LessonHttpError(409, '无法继续这堂课');
    const lesson = await service.start(saved.input, signal, saved.lesson);
    await archive(res.locals.userId, lesson.lessonId);
    res.status(201).json({ lesson, input: saved.input });
  }));
  router.get('/api/lessons/:id', endpoint(async (req, res) => { res.json(service.read(guardId(req))); }));
  router.post('/api/lessons/:id/actions', endpoint(async (req, res, signal) => {
    const input = lessonActionSchema.safeParse(req.body);
    if (!input.success) throw new LessonHttpError(400, '课堂动作无效');
    const result = await service.send(guardId(req), input.data, signal);
    await archive(res.locals.userId, result.lessonId);
    res.json(result);
  }));
  router.get('/api/lessons/:id/audio', endpoint(async (req, res, signal) => {
    if (voice.mode === 'unavailable') throw new LessonHttpError(503, '语音服务尚未配置');
    const query = mediaQuery.safeParse(req.query);
    if (!query.success) throw new LessonHttpError(400, '缺少有效的语音回合');
    const { turn, cue } = query.data;
    const wav = await service.media(guardId(req), 'tts', turn, cue || null, signal,
      (current, inner) => voice.synthesize(spokenNarration(current!.narration), inner));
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
  function attachSpeech(server: Server) {
    service.enableRealtime();
    attachLessonSpeech(server, service, voice, async (req, lessonId) => {
      const identity = authorize ? await authorize(req, lessonId) : true;
      return history && typeof identity !== 'string' ? false : identity;
    }, archive);
  }
  return Object.assign(router, { attachSpeech });
}
