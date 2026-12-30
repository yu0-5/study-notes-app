type LoadSentence = (index: number, signal: AbortSignal, receive: (pcm: ArrayBuffer, rate: number) => void) => Promise<void>;
type SentenceCount = number | ((index: number, signal: AbortSignal) => Promise<boolean>);
export type PlayStream = (load: LoadSentence, count: SentenceCount, started: (index: number, offset: number) => void,
  ended: () => void, key: string) => Promise<void>;
export type SentenceCache = { sentences: AudioBuffer[][]; bytes: number };
type Frame = { index: number; offset: number; buffer: AudioBuffer };
type Playing = { when: number; offset: number; end: number };

// 音频时钟决定当前播放位置。offset 只计算讲稿时长，排除网络断流和等待下一句的时间。
export async function playPcm(context: AudioContext, signal: AbortSignal, cache: SentenceCache, resume: number,
  interrupted: (heard: number) => void, load: LoadSentence, count: SentenceCount,
  started: Parameters<PlayStream>[2], drained: () => void) {
  const queued: Frame[] = [];
  const playing = new Map<AudioBufferSourceNode, Playing>();
  let duration = 0;
  let finished = 0;
  let nextTime = 0;
  let audible = -1;
  let scheduled = -1;
  let complete = false;
  let clock: number | undefined;
  let nextSentence: (() => void) | undefined;

  signal.addEventListener('abort', () => {
    window.clearTimeout(clock);
    nextSentence?.();
    let heard = finished;
    for (const [source, part] of playing) {
      if (context.currentTime >= part.when) {
        heard = Math.max(heard, Math.min(part.end, part.offset + context.currentTime - part.when));
      }
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    playing.clear();
    queued.length = 0;
    interrupted(heard);
  }, { once: true });

  function announce(index: number, when: number, offset: number) {
    if (signal.aborted || audible >= index) return;
    const delay = (when - context.currentTime) * 1000;
    if (delay > 0.01) {
      clock = window.setTimeout(() => announce(index, when, offset), Math.max(5, delay));
      return;
    }
    audible = index;
    started(index, offset);
    nextSentence?.();
  }

  // 只向设备预排约 600ms，空队列后以当前时钟接续，后续分片无需等待 JS 定时器开播。
  function pump() {
    if (signal.aborted) return;
    while (queued.length && playing.size < 5) {
      const { index, offset, buffer } = queued.shift()!;
      const skip = Math.max(0, resume - offset);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      const when = Math.max(context.currentTime, nextTime);
      nextTime = when + buffer.duration - skip;
      const end = offset + buffer.duration;
      playing.set(source, { when, offset: offset + skip, end });
      source.onended = () => {
        if (!playing.delete(source) || signal.aborted) return;
        source.disconnect();
        // 后台标签页中的定时器可能落后于音频时钟。
        if (audible < index) announce(index, when, offset + skip);
        finished = Math.max(finished, end);
        pump();
      };
      source.start(when, skip);
      if (scheduled !== index) {
        scheduled = index;
        announce(index, when, offset + skip);
      }
    }
    if (complete && !playing.size) drained();
  }

  for (let index = 0; typeof count === 'number' ? index < count : await count(index, signal); index++) {
    signal.throwIfAborted();
    // 最多预取下一句，保证可打断且不会无界积压尚未播放的音频。
    if (index && audible < index - 1 && duration > resume) {
      await new Promise<void>(resolve => { nextSentence = resolve; });
      nextSentence = undefined;
      signal.throwIfAborted();
    }
    const enqueue = (buffer: AudioBuffer) => {
      const offset = duration;
      duration += buffer.duration;
      if (duration <= resume) return;
      queued.push({ index, offset, buffer });
      pump();
    };
    const saved = cache.sentences[index];
    if (saved) {
      saved.forEach(enqueue);
      continue;
    }
    const frames: AudioBuffer[] = [];
    let bytes = 0;
    let open = true;
    let sampleRate = 0;
    let block: Float32Array;
    let size = 0;
    const flush = () => {
      if (!size) return;
      const buffer = context.createBuffer(1, size, sampleRate);
      buffer.getChannelData(0).set(block.subarray(0, size));
      size = 0;
      frames.push(buffer);
      enqueue(buffer);
    };
    try {
      await load(index, signal, (pcm, rate) => {
        if (signal.aborted || !open) return;
        bytes += pcm.byteLength;
        if (!Number.isInteger(rate) || rate < 8000 || rate > 48000 || !pcm.byteLength || pcm.byteLength % 2
          || (sampleRate && sampleRate !== rate) || bytes > 8 * 1024 * 1024) throw new Error('课堂音频分片格式或大小异常');
        sampleRate = rate;
        block ??= new Float32Array(Math.round(rate * 0.12));
        const samples = new DataView(pcm);
        for (let i = 0; i < pcm.byteLength; i += 2) {
          block[size++] = samples.getInt16(i, true) / 32768;
          if (size === block.length) flush();
        }
        // 首包立即播；后续小包合并成 40–120ms 的音源，保留句尾不足一帧的采样。
        if (!frames.length || size >= rate * 0.04) flush();
      });
    } finally { open = false; }
    signal.throwIfAborted();
    flush();
    if (!frames.length) throw new Error('讲解没有返回有效音频');
    // 完成的句子才可复用；取消过的半句必须重取。
    if (cache.bytes + bytes * 2 <= 8 * 1024 * 1024) {
      cache.sentences[index] = frames;
      cache.bytes += bytes * 2;
    }
  }
  signal.throwIfAborted();
  if (scheduled < 0) throw new Error('讲解没有可播放的音频');
  complete = true;
  pump();
}
