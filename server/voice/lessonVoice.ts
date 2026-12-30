import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { wavFromPcm } from '../../shared/lessonAudio.js';
import { createStreamingAsr, streamingProfile, type StartRecognition } from './streamingAsr.js';

type EmitPcm = (pcm: Buffer, rate: number) => void;

export type LessonVoice = {
  mode: 'live' | 'windows' | 'demo' | 'unavailable';
  stream?: StartRecognition;
  synthesize: (text: string, signal: AbortSignal) => Promise<Buffer>;
  synthesizeStream?: (text: string, signal: AbortSignal, emit: EmitPcm) => Promise<void>;
  transcribe: (wav: Buffer, signal: AbortSignal) => Promise<string>;
};

const upstream = 'https://openspeech.bytedance.com/api/v3';
const playbackRate = 24000;
const asrResult = z.object({ result: z.object({ text: z.string() }) });
const ttsFrame = z.object({ code: z.number(), data: z.string().nullish() });

async function readTts(response: Response, signal: AbortSignal, emit: EmitPcm) {
  if (!response.body) throw new Error('语音合成没有返回音频');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let remainder: number | undefined;
  let partial = '';
  let size = 0;
  let done = false;
  const consume = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('event:') || trimmed === 'data: [DONE]') return;
    const packet = ttsFrame.parse(JSON.parse(trimmed.replace(/^data:\s*/u, '')));
    if (packet.code === 20000000) { done = true; return; }
    if (done || packet.code !== 0) throw new Error('语音合成服务未正常完成');
    if (!packet.data) return;
    let bytes = Buffer.from(packet.data, 'base64');
    size += bytes.length;
    if (size > 8 * 1024 * 1024) throw new Error('语音片段超出大小限制');
    if (remainder !== undefined) bytes = Buffer.concat([Buffer.of(remainder), bytes]);
    remainder = bytes.length % 2 ? bytes.at(-1) : undefined;
    if (bytes.length >= 2) emit(bytes.subarray(0, bytes.length & ~1), playbackRate);
  };
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (!done) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      partial += decoder.decode(chunk.value, { stream: !chunk.done });
      const lines = partial.split('\n');
      partial = lines.pop() ?? '';
      lines.forEach(consume);
      if (partial.length > 512 * 1024) throw new Error('语音合成分帧超出大小限制');
      if (chunk.done) { consume(partial); break; }
    }
    if (!done || !size || size % 2) throw new Error('语音合成输出不完整');
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createVolcengineVoice(config: {
  apiKey?: string; asrProfile?: string; ttsProfile?: string; speaker?: string;
}, fetcher = fetch): LessonVoice {
  const key = config.apiKey?.trim();
  const speaker = config.speaker?.trim();
  const unavailable = () => { throw new Error('语音服务尚未配置，请使用文字课堂'); };
  if (!key || !speaker) return { mode: 'unavailable', synthesize: unavailable, transcribe: unavailable };
  const profile = config.asrProfile?.trim() || streamingProfile;
  const stream = profile === 'volc.bigasr.auc_turbo' ? undefined : createStreamingAsr(key, profile);

  const headers = (resource: string) => ({
    'Content-Type': 'application/json', 'X-Api-Key': key, 'X-Api-Resource-Id': resource, 'X-Api-Request-Id': randomUUID(),
  });
  const synthesizeStream = async (text: string, outerSignal: AbortSignal, emit: EmitPcm) => {
    const signal = AbortSignal.any([outerSignal, AbortSignal.timeout(25000)]);
    const response = await fetcher(upstream + '/tts/unidirectional', {
      method: 'POST', headers: headers(config.ttsProfile || 'seed-tts-2.0'), signal,
      body: JSON.stringify({ user: { uid: 'studynotes-lesson' },
        req_params: { text, speaker, audio_params: { format: 'pcm', sample_rate: playbackRate } } }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 403) throw new Error('火山引擎拒绝合成，请检查当前项目是否开通语音合成 2.0 和所选音色');
      throw new Error('语音合成服务不可用，请检查资源和音色权限');
    }
    return readTts(response, signal, emit);
  };
  return {
    mode: 'live',
    stream,
    synthesizeStream,
    async synthesize(text, signal) {
      const pcm: Buffer[] = [];
      await synthesizeStream(text, signal, bytes => pcm.push(bytes));
      return Buffer.from(wavFromPcm(Buffer.concat(pcm), playbackRate));
    },
    async transcribe(wav, outerSignal) {
      const signal = AbortSignal.any([outerSignal, AbortSignal.timeout(18000)]);
      if (stream) {
        const recognition = stream(signal, () => {});
        for (let offset = 44; offset < wav.length; offset += 6400) recognition.write(wav.subarray(offset, offset + 6400));
        recognition.finish();
        return recognition.result;
      }
      const response = await fetcher(upstream + '/auc/bigmodel/recognize/flash', {
        method: 'POST', headers: { ...headers(profile), 'X-Api-Sequence': '-1' }, signal,
        body: JSON.stringify({ user: { uid: 'studynotes-lesson' },
          audio: { data: wav.toString('base64'), format: 'wav', rate: 16000 },
          request: { model_name: 'bigmodel', enable_punc: true } }),
      });
      const code = response.headers.get('x-api-status-code');
      if (!response.ok || code !== '20000000') {
        await response.body?.cancel();
        if (code === '20000003' || code === '45000002') return '';
        if (code === '45000030') throw new Error('火山引擎未授权录音文件识别极速版，请检查密钥所属项目的开通管理');
        throw new Error('语音识别服务不可用，请检查极速识别资源权限');
      }
      return asrResult.parse(await response.json()).result.text.trim().slice(0, 1200);
    },
  };
}

// Windows 语音有额外的 RIFF 元数据，不能按固定的 44 字节 WAV 头切片。
export async function streamSentence(voice: LessonVoice, text: string, signal: AbortSignal, emit: EmitPcm) {
  signal.throwIfAborted();
  if (voice.synthesizeStream) return voice.synthesizeStream(text, signal, emit);
  const wav = await voice.synthesize(text, signal);
  signal.throwIfAborted();
  let rate = 0;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const chunk = wav.toString('ascii', offset, offset + 4);
    const length = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + length > wav.length) break;
    if (chunk === 'fmt ' && length >= 16 && wav.readUInt16LE(start) === 1
      && wav.readUInt16LE(start + 2) === 1 && wav.readUInt16LE(start + 14) === 16) rate = wav.readUInt32LE(start + 4);
    if (chunk === 'data' && rate && length && !(length % 2)) return emit(wav.subarray(start, start + length), rate);
    offset = start + length + length % 2;
  }
  throw new Error('无法播放合成的音频');
}

const demoAudio = (() => {
  const samples = playbackRate * 3;
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const envelope = Math.max(0, 1 - (i % 6000) / 3900) * Math.min(1, (i % 6000) / 240);
    pcm.writeInt16LE(Math.round(650 * envelope * Math.sin(2 * Math.PI * 440 * i / playbackRate)), i * 2);
  }
  return Buffer.from(wavFromPcm(pcm, playbackRate));
})();

export const demoLessonVoice: LessonVoice = {
  mode: 'demo',
  async synthesize(_text, signal) { signal.throwIfAborted(); return demoAudio; },
  async transcribe(_wav, signal) { signal.throwIfAborted(); return '能换个例子说说现在这一步吗？'; },
};
