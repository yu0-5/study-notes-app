import { apiFetch } from '../../services/apiClient';
import { lessonSnapshotSchema, type LessonAction, type LessonSnapshot } from '../../../shared/lesson';
import { agentRequestSchema, type AgentRunRequest } from '../../../shared/agent';

const root = '/api/lessons';
const post = (body: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

async function request(path: string, init?: RequestInit) {
  const response = await apiFetch(root + path, init);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.message === 'string' ? body.message : '课堂请求失败，请重试');
  }
  return response;
}

export async function startLesson(input: AgentRunRequest, signal: AbortSignal) {
  return lessonSnapshotSchema.parse(await (await request('', { ...post(input), signal })).json());
}

export async function reopenLesson(id: string, signal: AbortSignal) {
  const data = await (await request('/' + id + '/reopen', { ...post({}), signal })).json();
  return { input: agentRequestSchema.parse(data.input), lesson: lessonSnapshotSchema.parse(data.lesson) };
}

export async function lessonAction(current: LessonSnapshot, action: LessonAction['action'], signal?: AbortSignal) {
  const body = { actionId: crypto.randomUUID(), turn: current.turn, cueId: current.cue?.id ?? null, action };
  const response = await request('/' + current.lessonId + '/actions', { ...post(body), signal, keepalive: action.type === 'stop' });
  return lessonSnapshotSchema.parse(await response.json());
}

const mediaPath = (current: LessonSnapshot, endpoint: string) =>
  '/' + current.lessonId + '/' + endpoint + '?' + new URLSearchParams({ turn: String(current.turn), cue: current.cue?.id ?? '' });

export async function lessonAudio(current: LessonSnapshot, signal: AbortSignal) {
  return (await request(mediaPath(current, 'audio'), { signal })).arrayBuffer();
}
export function streamTranscript(current: LessonSnapshot, signal: AbortSignal, update: (text: string) => void) {
  signal.throwIfAborted();
  const url = new URL(root + mediaPath(current, 'speech'), window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url);
  const queue: Array<ArrayBuffer | string> = [];
  let finished = false;
  let settled = false;
  function send(data: ArrayBuffer | string) {
    if (settled || finished) return;
    if (socket.readyState === WebSocket.OPEN) socket.send(data);
    else queue.push(data);
  }
  const result = new Promise<string>((resolve, reject) => {
    function settle(error?: string, text = '') {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      queue.length = 0;
      socket.close();
      if (error) reject(new Error(error));
      else resolve(text);
    }
    const timer = window.setTimeout(() => settle('语音识别超时'), 37000);
    const abort = () => settle('语音已取消');
    signal.addEventListener('abort', abort, { once: true });
    socket.onopen = () => {
      if (!settled) for (const data of queue.splice(0)) socket.send(data);
    };
    socket.onerror = socket.onclose = () => settle('语音连接中断');
    socket.onmessage = event => {
      if (settled) return;
      try {
        const { type, text } = JSON.parse(event.data);
        if (typeof text !== 'string' || text.length > 1200) throw new Error();
        if (type === 'partial') update(text);
        else if (type === 'final' && finished) settle(undefined, text);
        else settle(type === 'error' && text ? text : '识别结果无效');
      } catch { settle('识别结果无效'); }
    };
  });
  return { result, write: (data: ArrayBuffer) => send(data), finish() { send('finish'); finished = true; } };
}
