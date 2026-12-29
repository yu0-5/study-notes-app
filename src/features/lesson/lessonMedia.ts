import { maxRecordingSeconds, microphoneRate } from '../../../shared/lessonAudio';

export function isPlaybackEcho(transcript: string, narration: string) {
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const heard = normalize(transcript);
  return heard.length >= 6 && normalize(narration).includes(heard);
}

export function createLessonPlayer() {
  const context = new AudioContext();
  // Replaying the interrupted segment after a reply normally needs only two buffers.
  const recent = new Map<string, AudioBuffer>();
  const maxBufferBytes = 8 * 1024 * 1024;
  let output: AudioBufferSourceNode | undefined;
  let pending: AbortController | undefined;
  let confirmation: number | undefined;
  const stop = () => {
    window.clearTimeout(confirmation);
    pending?.abort();
    pending = undefined;
    if (!output) return;
    output.onended = null;
    output.stop();
    output.disconnect();
    output = undefined;
  };
  return {
    context,
    stop,
    close: () => { stop(); recent.clear(); void context.close().catch(() => {}); },
    async play(load: (signal: AbortSignal) => Promise<ArrayBuffer>, started: () => void, ended: () => void, key?: string) {
      stop();
      const controller = new AbortController();
      pending = controller;
      try {
        let buffer = key ? recent.get(key) : undefined;
        if (!buffer) {
          const data = await load(controller.signal);
          controller.signal.throwIfAborted();
          buffer = await context.decodeAudioData(data);
          controller.signal.throwIfAborted();
        }
        if (context.state !== 'running') throw new Error('声音播放受浏览器限制，请重新开启声音或使用文字');
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        output = source;
        source.onended = () => {
          source.disconnect();
          if (output !== source || controller.signal.aborted) return;
          output = undefined;
          // Give the mic's onset detector time to report speech in the last audio frame.
          confirmation = window.setTimeout(() => {
            if (controller.signal.aborted) return;
            pending = undefined;
            ended();
          }, 140);
        };
        source.start();
        if (key && buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT <= maxBufferBytes) {
          recent.delete(key);
          if (recent.size >= 2) recent.delete(recent.keys().next().value!);
          recent.set(key, buffer);
        }
        started();
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    },
  };
}

// PCM in from AudioWorklet is sampled at the audio context rate, which varies by device.
function encodeRecording(chunks: Float32Array[], size: number, rate: number) {
  const samples = new Float32Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    samples.set(chunk, offset);
    offset += chunk.length;
  }
  const ratio = rate / microphoneRate;
  const frameCount = Math.floor(size / ratio);
  const pcm = new Uint8Array(frameCount * 2);
  const data = new DataView(pcm.buffer);
  for (let i = 0; i < frameCount; i++) {
    const first = Math.floor(i * ratio);
    const last = Math.max(first + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let sample = first; sample < last; sample++) sum += samples[sample] ?? 0;
    const value = Math.max(-1, Math.min(1, sum / (last - first)));
    data.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return pcm.buffer;
}

export async function startLessonMic(context: AudioContext, signal: AbortSignal, events: {
  start: () => boolean;
  frame: (pcm: ArrayBuffer) => void;
  end: () => void;
  lost: () => void;
}) {
  if (!navigator.mediaDevices || !context.audioWorklet) throw new Error('当前浏览器或连接无法访问麦克风');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  let node: AudioWorkletNode | undefined;
  let input: MediaStreamAudioSourceNode | undefined;
  let silent: GainNode | undefined;
  const stop = () => {
    signal.removeEventListener('abort', stop);
    node?.port.close();
    input?.disconnect();
    node?.disconnect();
    silent?.disconnect();
    stream.getTracks().forEach(track => { track.removeEventListener('ended', events.lost); track.stop(); });
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', stop, { once: true });
    await context.audioWorklet.addModule(import.meta.env.BASE_URL + 'lesson-mic-worklet.js');
    signal.throwIfAborted();
    input = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, 'studynotes-lesson-mic');
    silent = context.createGain();
    silent.gain.value = 0;
    input.connect(node).connect(silent).connect(context.destination);
    stream.getTracks().forEach(track => track.addEventListener('ended', events.lost, { once: true }));

    const rate = context.sampleRate;
    const limit = rate * maxRecordingSeconds;
    let lookBehind: Float32Array[] = [];
    let recentLength = 0;
    let recording: Float32Array[] | undefined;
    let length = 0;
    let voiced = 0;
    let quiet = 0;
    let floor = 0.006;
    node.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (signal.aborted) return;
      const chunk = event.data;
      const energy = Math.sqrt(chunk.reduce((sum, value) => sum + value * value, 0) / chunk.length);
      const audible = energy >= Math.max(0.022, floor * 3);
      if (!recording) {
        lookBehind.push(chunk);
        recentLength += chunk.length;
        while (recentLength > rate * 0.24 && lookBehind.length > 1) recentLength -= lookBehind.shift()!.length;
        if (!audible) floor = Math.min(0.025, floor * 0.94 + energy * 0.06);
        // Keep short consonant gaps from resetting the onset detector.
        voiced = audible ? voiced + chunk.length : Math.max(0, voiced - chunk.length);
        if (voiced < rate * 0.08) return;
        voiced = 0;
        if (!events.start()) return;
        recording = lookBehind;
        length = recentLength;
        lookBehind = [];
        recentLength = quiet = 0;
      } else {
        recording.push(chunk);
        length += chunk.length;
        quiet = audible ? 0 : quiet + chunk.length;
      }
      const end = quiet >= rate * 0.48 || length >= limit - chunk.length;
      while (recording.length >= 10 || (end && recording.length)) {
        const batch = recording.splice(0, 10);
        const size = batch.reduce((n, part) => n + part.length, 0);
        events.frame(encodeRecording(batch, size, rate));
      }
      if (!end) return;
      recording = undefined;
      length = quiet = 0;
      events.end();
    };
  } catch (error) { stop(); throw error; }
}
