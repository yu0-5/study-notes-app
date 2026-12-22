import { randomUUID } from 'node:crypto';
import type { AgentRunRequest } from '../../shared/agent.js';
import type { LessonAction, LessonCue, LessonSnapshot } from '../../shared/lesson.js';
import { createCorpus, type Corpus } from '../agent/corpus.js';
import { createLessonGraph, initialLesson, LessonConflict, type LessonState } from './graph.js';
import type { LessonModel } from './model.js';

export class LessonHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type Operation = { controller: AbortController; id: string; result: Promise<LessonSnapshot> };
type Session = {
  id: string;
  corpus: Corpus;
  input: AgentRunRequest;
  lesson: LessonState;
  revision: number;
  touched: number;
  actions: Set<string>;
  pending?: Operation;
  media: Partial<Record<'tts' | 'asr', AbortController>>;
};

const lifetime = 30 * 60 * 1000;
const maxSessions = 16;

export function createLessonService(model: LessonModel, acquire: () => (() => void) | null, voice: LessonSnapshot['voice']) {
  const sessions = new Map<string, Session>();
  let opening = 0;

  const closeMedia = (session: Session) => {
    Object.values(session.media).forEach(controller => controller.abort());
    session.media = {};
  };

  function lookup(id: string) {
    const session = sessions.get(id);
    if (!session) throw new LessonHttpError(404, '课堂已过期或无法访问，请重新开课');
    if (Date.now() - session.touched > lifetime) {
      session.pending?.controller.abort();
      closeMedia(session);
      sessions.delete(id);
      throw new LessonHttpError(404, '课堂已过期，请重新开课');
    }
    session.touched = Date.now();
    return session;
  }

  function snapshot({ id, lesson, revision }: Session): LessonSnapshot {
    const questionVisible = lesson.phase === 'checking' || (lesson.phase === 'listening' && lesson.returnTo === 'question'
      && lesson.current?.kind !== 'feedback');
    return {
      lessonId: id, title: lesson.title, revision, voice, phase: lesson.phase, turn: lesson.turn, step: lesson.step,
      total: lesson.segments.length, cue: lesson.current, question: questionVisible ? lesson.check?.prompt ?? null : null,
      lastPlayedId: lesson.lastPlayedId, limitations: lesson.limitations, outcome: lesson.outcome, latestAnswer: lesson.latestAnswer,
    };
  }

  async function run<T>(operation: () => Promise<T>) {
    const release = acquire();
    if (!release) throw new LessonHttpError(409, '已有学习任务在使用模型，请稍后重试');
    try { return await operation(); }
    finally { release(); }
  }

  async function invoke(session: Session, action: LessonAction['action'] | { type: 'prepare' }, signal: AbortSignal) {
    const graph = createLessonGraph(session.corpus, model, signal, run);
    const { lesson } = await graph.invoke({ lesson: session.lesson, action }, { signal, recursionLimit: 8 });
    signal.throwIfAborted();
    return lesson;
  }

  async function start(input: AgentRunRequest, signal: AbortSignal, restored?: LessonState) {
    for (const [id, session] of sessions) {
      if (Date.now() - session.touched > lifetime || session.lesson.phase === 'stopped') {
        session.pending?.controller.abort();
        closeMedia(session);
        sessions.delete(id);
      }
    }
    if (sessions.size + opening >= maxSessions) {
      const oldest = [...sessions.values()].filter(session => session.lesson.phase === 'completed')
        .sort((a, b) => a.touched - b.touched)[0];
      if (!oldest) throw new LessonHttpError(429, '课堂数量已达上限，请关闭旧课堂后重试');
      sessions.delete(oldest.id);
    }
    let corpus;
    try { corpus = createCorpus(input.documents); }
    catch (error) { throw new LessonHttpError(400, error instanceof Error ? error.message : '资料校验失败'); }
    const session: Session = { id: randomUUID(), input, corpus, lesson: initialLesson(input.goal, input.primaryDocumentId),
      revision: 1, touched: Date.now(), actions: new Set(), media: {} };
    opening++;
    try {
      if (restored) {
        for (const evidence of restored.evidence) corpus.read.set(evidence.evidenceId, evidence);
        session.lesson = restored;
      } else session.lesson = await invoke(session, { type: 'prepare' }, signal);
      session.touched = Date.now();
      sessions.set(session.id, session);
      return snapshot(session);
    } finally { opening--; }
  }

  function send(id: string, envelope: LessonAction, requestSignal: AbortSignal): Promise<LessonSnapshot> {
    const session = lookup(id);
    const { lesson } = session;
    const { action, actionId, turn, cueId } = envelope;
    const type = action.type;
    if (session.actions.has(actionId)) return Promise.resolve(snapshot(session));
    if (session.pending?.id === actionId) return session.pending.result;
    if (type !== 'stop' && (turn !== lesson.turn || cueId !== (lesson.current?.id ?? null))) return Promise.resolve(snapshot(session));
    if (type === 'stop' && lesson.phase === 'stopped') return Promise.resolve(snapshot(session));
    if (type !== 'stop' && ['stopped', 'completed'].includes(lesson.phase)) return Promise.resolve(snapshot(session));
    if (session.pending && !['stop', 'interrupt'].includes(type)) {
      throw new LessonHttpError(409, '课堂正在处理上一项操作');
    }
    if (type === 'played' && (!lesson.current || lesson.phase === 'listening')) return Promise.resolve(snapshot(session));
    if (type === 'resume' && lesson.phase !== 'listening') throw new LessonHttpError(409, '课堂当前无需继续');
    if (type === 'ask' && lesson.phase !== 'listening') throw new LessonHttpError(409, '请先打断当前讲解');
    if (['answer', 'skip'].includes(type) && !snapshot(session).question) {
      throw new LessonHttpError(409, '当前没有待答的理解检查');
    }
    if (session.actions.size >= 240 && type !== 'stop') throw new LessonHttpError(429, '本堂课已达到操作上限，请重新开课');

    if (type === 'interrupt' || type === 'stop') {
      session.pending?.controller.abort();
      closeMedia(session);
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([requestSignal, controller.signal]);
    const result = invoke(session, action, signal).then(next => {
      if (session.pending?.controller !== controller) return snapshot(session);
      if (next.turn !== lesson.turn || next.current?.id !== lesson.current?.id) closeMedia(session);
      session.lesson = next;
      session.revision++;
      session.actions.add(actionId);
      return snapshot(session);
    }).catch(error => {
      if (controller.signal.aborted && !requestSignal.aborted && session.pending?.controller !== controller) return snapshot(session);
      if (error instanceof LessonConflict) throw new LessonHttpError(409, error.message);
      throw error;
    }).finally(() => { if (session.pending?.controller === controller) delete session.pending; });
    session.pending = { controller, id: actionId, result };
    return result;
  }

  async function media<T>(id: string, mode: 'tts' | 'asr', turn: number, cueId: string | null, requestSignal: AbortSignal,
    operation: (cue: LessonCue | null, signal: AbortSignal) => Promise<T>) {
    const session = lookup(id);
    const { lesson } = session;
    const correctPhase = mode === 'asr' ? lesson.phase === 'listening' : lesson.phase !== 'listening' && Boolean(lesson.current);
    if (!correctPhase || lesson.turn !== turn || (lesson.current?.id ?? null) !== cueId) {
      throw new LessonHttpError(409, '这个语音回合已结束');
    }
    if (session.media[mode]) throw new LessonHttpError(409, '同一课堂已有语音请求');
    const controller = new AbortController();
    session.media[mode] = controller;
    const signal = AbortSignal.any([requestSignal, controller.signal]);
    try {
      const output = await operation(lesson.current, signal);
      signal.throwIfAborted();
      return output;
    } finally {
      if (session.media[mode] === controller) delete session.media[mode];
    }
  }
  function checkpoint(id: string) {
    const { input, lesson, revision } = lookup(id);
    return { input, lesson, revision };
  }
  return { start, send, media, checkpoint, read: (id: string) => snapshot(lookup(id)) };
}
