import type { LessonAction, LessonCue, LessonSnapshot } from '../../../shared/lesson';
import { frameBytes, maxPcmBytes, microphoneRate } from '../../../shared/lessonAudio';
import { liveServerSchema, packAudio, unpackAudio, type LiveClientMessage } from '../../../shared/lessonLive';

export type Connection = 'connecting' | 'ready' | 'reconnecting' | 'offline';
type Sentence = (cue: LessonCue, turn: number, index: number, actionId: string) => void;
type Command = { fail: (reason: Error) => void; complete: (lesson: LessonSnapshot) => void; sentence: Sentence };
type Transfer = {
  fail: (reason: Error) => void;
  end: (text?: string) => void;
  partial?: (text: string) => void;
  audio?: (packet: ReturnType<typeof unpackAudio>) => void;
};

// Media and commands share a socket, but cancellation is scoped to one stream
// or action. Never replay microphone frames or pending paid requests on reconnect.
export function createLiveClass(lessonId: string, sync: (lesson: LessonSnapshot) => void,
  state: (status: Connection) => void, archiveStatus?: (warning: string) => void) {
  const url = new URL('/api/lessons/' + lessonId + '/live', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let socket: WebSocket | undefined;
  let online = false;
  let closed = false;
  let retries = 0;
  let serial = 0;
  let heartbeat: number | undefined;
  let reconnect: number | undefined;
  const actions = new Map<string, Command>();
  const streams = new Map<number, Transfer>();
  const offline = () => new Error('课堂连接中断，请确认进度后继续');

  function send(payload: LiveClientMessage | ArrayBuffer) {
    if (!online || socket?.readyState !== WebSocket.OPEN) throw offline();
    if (socket.bufferedAmount > 256 * 1024) throw new Error('语音网络拥堵，请稍后重试');
    socket.send(payload instanceof ArrayBuffer ? payload : JSON.stringify(payload));
  }

  function receive(data: unknown) {
    if (data instanceof ArrayBuffer) {
      const packet = unpackAudio(new Uint8Array(data));
      streams.get(packet.streamId)?.audio?.(packet);
      return;
    }
    if (typeof data !== 'string' || data.length > 512 * 1024) throw new Error('课堂消息大小异常');
    const msg = liveServerSchema.parse(JSON.parse(data));
    switch (msg.type) {
      case 'snapshot':
        if (msg.lesson.lessonId !== lessonId) throw new Error('课堂归属不匹配');
        if (msg.actionId) {
          const task = actions.get(msg.actionId);
          if (!task) return;
          archiveStatus?.(msg.warning ?? '');
          task.complete(msg.lesson);
        }
        else {
          sync(msg.lesson);
          if (closed) return;
          online = true;
          retries = 0;
          state('ready');
        }
        break;
      case 'sentence': actions.get(msg.actionId)?.sentence(msg.cue, msg.turn, msg.index, msg.actionId); break;
      case 'tts.end': streams.get(msg.streamId)?.end(); break;
      case 'asr.partial': streams.get(msg.streamId)?.partial?.(msg.text); break;
      case 'asr.final': streams.get(msg.streamId)?.end(msg.text); break;
      case 'error': {
        const reason = new Error(msg.message);
        if (msg.actionId) actions.get(msg.actionId)?.fail(reason);
        else if (msg.streamId) streams.get(msg.streamId)?.fail(reason);
        else throw reason;
        break;
      }
    }
  }

  function disconnect() {
    window.clearInterval(heartbeat);
    const previous = socket;
    socket = undefined;
    online = false;
    previous?.close();
    for (const task of actions.values()) task.fail(offline());
    for (const task of streams.values()) task.fail(offline());
    if (closed) return;
    if (retries >= 4) { state('offline'); return; }
    state('reconnecting');
    reconnect = window.setTimeout(connect, 500 * 2 ** retries++);
  }

  function connect() {
    if (closed) return;
    try { socket = new WebSocket(url); } catch { disconnect(); return; }
    const current = socket;
    current.binaryType = 'arraybuffer';
    let last = Date.now();
    current.onmessage = event => {
      if (socket !== current) return;
      try {
        receive(event.data);
        last = Date.now();
      } catch { disconnect(); }
    };
    current.onerror = current.onclose = () => { if (socket === current) disconnect(); };
    heartbeat = window.setInterval(() => {
      if (!online || Date.now() - last > 25000) { disconnect(); return; }
      try { send({ type: 'ping' }); } catch { disconnect(); }
    }, 10000);
  }

  function command(current: LessonSnapshot, action: LessonAction['action'], signal: AbortSignal, sentence: Sentence) {
    const actionId = crypto.randomUUID();
    const turn = current.turn;
    return new Promise<LessonSnapshot>((resolve, reject) => {
      signal.throwIfAborted();
      const timer = window.setTimeout(() => { fail(new Error('课堂请求超时')); disconnect(); }, 65000);
      const abort = () => fail(signal.reason);
      const cleanup = () => {
        actions.delete(actionId);
        window.clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      };
      const fail = (reason: Error) => { cleanup(); reject(reason); };
      signal.addEventListener('abort', abort, { once: true });
      actions.set(actionId, { fail, sentence, complete: lesson => { cleanup(); resolve(lesson); } });
      try {
        send({ type: 'action', envelope: { actionId, turn, cueId: current.cue?.id ?? null, action } });
      } catch { fail(offline()); }
    });
  }

  function transfer(id: number, signal: AbortSignal, init: LiveClientMessage, handlers: Pick<Transfer, 'audio' | 'partial'>) {
    return new Promise<string>((resolve, reject) => {
      signal.throwIfAborted();
      const abort = () => cancel(new Error('语音已取消'));
      const timer = window.setTimeout(() => cancel(new Error('语音服务超时，请重试')), 37000);
      function cleanup() {
        streams.delete(id);
        window.clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      }
      function fail(reason: Error) { cleanup(); reject(reason); }
      function cancel(error: Error) {
        fail(error);
        try { send({ type: 'cancel', streamId: id }); } catch { /* socket already closed */ }
      }
      streams.set(id, { ...handlers, fail, end(text) {
        if ((text === undefined) !== Boolean(handlers.audio)) { cancel(new Error('语音结束帧无效')); return; }
        cleanup();
        resolve(text ?? '');
      } });
      signal.addEventListener('abort', abort, { once: true });
      try { send(init); } catch { fail(offline()); }
    });
  }

  async function audio(turn: number, cueId: string, index: number, signal: AbortSignal,
    receivePcm: (pcm: ArrayBuffer, rate: number) => void) {
    const streamId = ++serial;
    let expected = 0;
    let size = 0;
    let sampleRate: number | undefined;
    await transfer(streamId, signal, { type: 'tts.start', streamId, turn, cueId, index }, {
      audio({ pcm, seq, rate }) {
        size += pcm.length;
        sampleRate ??= rate;
        if (seq !== expected++ || sampleRate !== rate || size > 8 * 1024 * 1024) throw new Error('音频分片异常');
        receivePcm(pcm.slice().buffer, rate);
      },
    });
    if (!size) throw new Error('语音服务没有返回有效音频');
  }

  function transcript(current: LessonSnapshot, signal: AbortSignal, partial: (text: string) => void) {
    const streamId = ++serial;
    let seq = 0;
    let size = 0;
    let finished = false;
    const result = transfer(streamId, signal, {
      type: 'asr.start', streamId, turn: current.turn, cueId: current.cue?.id ?? null,
    }, { partial }).then(text => {
      if (!finished) throw new Error('语音识别提前结束');
      return text;
    });
    function post(frame?: ArrayBuffer) {
      if (finished || !streams.has(streamId)) return;
      try {
        if (frame) {
          size += frame.byteLength;
          if (size > maxPcmBytes || frame.byteLength > frameBytes) throw new Error('录音超出限制');
          send(packAudio(streamId, seq++, microphoneRate, new Uint8Array(frame)));
        } else { finished = true; send({ type: 'asr.finish', streamId }); }
      } catch { disconnect(); }
    }
    return { result, write: (frame: ArrayBuffer) => post(frame), finish: () => post() };
  }

  state('connecting');
  connect();
  return {
    ready: () => online, audio, command, transcript,
    close() { closed = true; window.clearTimeout(reconnect); disconnect(); },
  };
}

export type LiveClass = ReturnType<typeof createLiveClass>;
