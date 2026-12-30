import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { chromium } from 'playwright-core';
import { deepSeekLessonModel, demoLessonModel } from '../server/lessons/model.ts';
import { spokenNarration } from '../shared/lessonAudio.ts';
import { createLessonRouter } from '../server/routes/lessons.ts';
import { createVolcengineVoice, demoLessonVoice } from '../server/voice/lessonVoice.ts';
import { demoDocuments } from '../src/data/demoDocuments.ts';

// Separate the two paid scenarios so that a model retry cannot consume the ASR budget.
const live = process.argv.includes('--live');
const liveReply = process.argv.includes('--live-reply');
assert(!(live && liveReply), '请单独运行一种付费验收');
const calls = { deepseek: 0, tts: 0, asr: 0 };
if (live || liveReply) process.loadEnvFile();
const cloud = (live || liveReply) && createVolcengineVoice({
  apiKey: process.env.VOICE_API_KEY, speaker: process.env.VOICE_TTS_SPEAKER,
  asrProfile: process.env.VOICE_ASR_PROFILE, ttsProfile: process.env.VOICE_TTS_PROFILE,
});
if (live) assert(cloud.mode === 'live' && cloud.stream && cloud.synthesizeStream, '需配置豆包合成与流式识别');
const spokenReplies = [];
let askStarted, firstSentence, modelFinished, firstPcm;
if (liveReply) {
  assert(cloud.mode === 'live' && cloud.synthesizeStream && process.env.MODEL_API_KEY, '需配置 DeepSeek 和豆包合成');
  const request = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    assert.equal(JSON.parse(init.body).tool_choice.function.name, 'explain_sentences');
    assert.equal(calls.deepseek, 0, '本次只允许一次答疑请求');
    calls.deepseek++;
    askStarted = Date.now();
    return request(url, { ...init, redirect: 'error' });
  };
}
const first = '为什么要先确认？';
const help = '能换个例子说说现在这一步吗？';
const answer = '这一步是会计计量，因为要确定资产入账的金额。';
const transcripts = [first, help, answer];
const previewNote = '确认决定要不要记账';
const restNote = '确认之后再计量';
const pcm = [];
let rate;
const audioGate = Promise.withResolvers();
const replyGate = Promise.withResolvers();
const voice = {
  ...demoLessonVoice,
  async synthesizeStream(text, signal, emit) {
    if (liveReply && text === spokenReplies[calls.tts]) {
      assert(calls.tts < 3);
      calls.tts++;
      await cloud.synthesizeStream(text, signal, (bytes, sampleRate) => {
        firstPcm ??= Date.now();
        emit(bytes, sampleRate);
      });
      return;
    }
    if (live && text === answer) {
      assert.equal(calls.tts, 0);
      calls.tts++;
      const started = Date.now();
      await cloud.synthesizeStream(answer, signal, (bytes, sampleRate) => {
        if (!pcm.length) console.log('TTS first PCM ms', Date.now() - started);
        rate ??= sampleRate;
        assert.equal(sampleRate, rate);
        pcm.push(bytes);
        emit(bytes, sampleRate);
      });
      console.log('TTS total ms', Date.now() - started, 'chunks', pcm.length);
      return;
    }
    const wav = await demoLessonVoice.synthesize(text, signal);
    const samples = wav.subarray(44);
    const sampleRate = wav.readUInt32LE(24);
    const firstChunk = Math.floor(sampleRate * 0.72) * 2;
    emit(samples.subarray(0, firstChunk), sampleRate);
    if (text === answer) {
      await audioGate.promise;
      signal.throwIfAborted();
      emit(samples.subarray(firstChunk), sampleRate);
    }
  },
  stream(signal, partial) {
    const transcript = transcripts.shift();
    assert(transcript);
    if (live && transcript === answer) {
      assert.equal(calls.asr, 0);
      calls.asr++;
      const start = Date.now();
      const stream = cloud.stream(signal, partial);
      return { ...stream, result: stream.result.then(text => {
        console.log('ASR ms including speech', Date.now() - start, 'synthetic result', text);
        return text;
      }) };
    }
    let complete;
    let voiced = false;
    return {
      result: new Promise(resolve => { complete = resolve; }),
      write(pcm) {
        if (!voiced && pcm.some(byte => byte !== 0)) {
          voiced = true;
          partial(transcript.slice(0, 3));
        }
      },
      finish() { complete(voiced ? transcript : ''); },
    };
  },
};
const secret = randomUUID();
const allowed = req => req.headers.cookie === 'test=' + secret;
const model = {
  ...demoLessonModel,
  async plan(...args) {
    const plan = await demoLessonModel.plan(...args);
    plan.segments[1].narration = answer;
    return plan;
  },
  async reply(input, signal, publish) {
    if (liveReply && input.question === first) {
      const reply = await deepSeekLessonModel.reply(input, signal, sentence => {
        firstSentence ??= Date.now();
        publish(sentence);
        spokenReplies.push(spokenNarration(sentence.narration));
      });
      modelFinished = Date.now();
      return reply;
    }
    const base = await demoLessonModel.reply(input, signal);
    if (input.question !== first) return base;
    const a = { ...base, narration: '先确认这笔业务要不要记账。', board: [{ id: 'a', kind: 'note', label: previewNote }] };
    const b = { ...base, narration: '如果需要记账，再确定金额。', board: [{ id: 'b', kind: 'note', label: restNote }], citations: [] };
    publish(a);
    await replyGate.promise;
    signal.throwIfAborted();
    publish(b);
    return { ...base, narration: a.narration + b.narration, board: [...a.board, ...b.board] };
  },
};
const router = createLessonRouter({ model, voice, acquire: () => () => {}, authorize: async req => allowed(req) });
const app = express();
app.use((req, res, next) => allowed(req) ? next() : res.sendStatus(403));
app.get('/api/account/session', (_, res) => res.json({ enabled: false }));
app.use(express.json(), router, express.static('dist'));
const browser = await chromium.launch(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'msedge' });
const server = app.listen(0, '127.0.0.1');
router.attachSpeech(server);
try {
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage({ permissions: [] });
  await page.context().addCookies([{ name: 'test', value: secret, url: base, httpOnly: true }]);
  page.setDefaultTimeout(live || liveReply ? 60000 : 15000);
  await page.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.sent = [];
    window.received = [];
    window.packets = [];
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        if (!this.url.endsWith('/live')) return;
        window.classSocket = this;
        this.addEventListener('message', event => {
          if (typeof event.data === 'string') window.received.push(JSON.parse(event.data));
          else window.packets.push(new DataView(event.data).getUint32(0));
        });
      }
      send(data) {
        if (typeof data === 'string' && this.url.endsWith('/live')) window.sent.push(JSON.parse(data));
        return super.send(data);
      }
    };
    // A tone goes only to an isolated MediaStream, never to a speaker.
    navigator.mediaDevices.getUserMedia = async () => {
      const mic = new AudioContext();
      await mic.resume();
      const sink = mic.createMediaStreamDestination();
      window.speak = replay => {
        if (replay) {
          const student = mic.createBufferSource();
          const samples = Uint8Array.from(atob(replay.data), c => c.charCodeAt(0));
          const raw = new DataView(samples.buffer);
          student.buffer = mic.createBuffer(1, samples.length / 2, replay.rate);
          const channel = student.buffer.getChannelData(0);
          for (let i = 0; i < channel.length; i++) channel[i] = raw.getInt16(2 * i, true) / 32768;
          student.connect(sink);
          start.call(student);
          return;
        }
        const tone = mic.createOscillator();
        tone.connect(sink);
        tone.start();
        tone.stop(mic.currentTime + 0.35);
      };
      return sink.stream;
    };
    const proto = AudioBufferSourceNode.prototype;
    const { start, stop } = proto;
    window.playedChunks = 0;
    proto.start = function (...args) {
      const began = Math.max(this.context.currentTime, args[0] || 0);
      window.elapsed ??= () => this.context.currentTime - began;
      if (this.buffer.getChannelData(0).some(value => value !== 0)) {
        this.addEventListener('ended', () => {
          if (!this.cancelled) window.playedChunks++;
        }, { once: true });
      }
      return start.apply(this, args);
    };
    proto.stop = function (...args) {
      this.cancelled = true;
      window.stopped ??= window.elapsed();
      return stop.apply(this, args);
    };
  });
  const fallback = [];
  page.on('request', req => {
    if (/\/(audio|transcript|actions)(?:\?|$)/.test(req.url())) fallback.push(req.url());
  });
  const confirmation = (cue, occurrence = 0) => page.waitForFunction(([id, index]) => {
    const played = window.sent.filter(m => m.type === 'action' && m.envelope.action.type === 'played' && m.envelope.cueId === id);
    const action = played[index]?.envelope;
    return action && window.received.find(m => m.type === 'snapshot' && m.actionId === action.actionId)?.lesson;
  }, [cue, occurrence]).then(handle => handle.jsonValue());
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.goto(base);
  await page.locator('input[type=file]').first().setInputFiles({
    name: '会计.md', mimeType: 'text/markdown', buffer: Buffer.from(demoDocuments[0].content),
  });
  await page.getByRole('tab', { name: '互动讲解' }).click();
  await page.locator('#lesson-goal').fill('讲解会计的确认、计量和传递');
  await click('开始讲解');
  await page.waitForFunction(() => window.received.some(m => m.type === 'snapshot' && !m.actionId));
  await page.evaluate(() => window.classSocket.close());
  await page.waitForFunction(() => window.received.filter(m => m.type === 'snapshot' && !m.actionId).length === 2);
  const snapshots = await page.evaluate(() => window.received.filter(m => m.type === 'snapshot'));
  assert.deepEqual(snapshots[1], snapshots[0], '重连不应推进课堂');
  console.log('PASS reconnect with identical snapshot');
  await click('本段已读完');
  const board = page.getByRole('region', { name: '课堂板书' });
  await board.getByText('从经济事项到决策信息', { exact: true }).waitFor();
  const before = await board.innerText();
  await click('开启麦克风');
  await page.getByRole('button', { name: '关闭麦克风' }).waitFor();
  await click('开启声音');
  await page.getByText('正在播报', { exact: true }).waitFor();
  await page.waitForFunction(() => window.playedChunks > 0);
  if (!live) {
    assert.equal(await page.evaluate(() => window.received.some(m => m.type === 'tts.end')), false);
    audioGate.resolve();
    console.log('PASS non-silent audio played while TTS completion withheld');
  }
  await page.waitForFunction(() => window.received.some(m => m.type === 'tts.end'));
  assert(await page.evaluate(() => window.packets.length > 1));
  await page.waitForFunction(() => window.elapsed?.() > 1.2);
  await page.evaluate(() => window.speak());
  await page.getByText('正在听你说…', { exact: true }).waitFor();
  assert.equal(await board.innerText(), before);
  const { stopped, chunks } = await page.evaluate(() => ({ stopped: window.stopped, chunks: window.playedChunks }));
  assert(stopped > 1 && stopped < (live ? 10 : 3));
  if (liveReply) {
    await page.waitForFunction(() => window.received.some(m => m.type === 'sentence' || m.type === 'error'));
    const cue = await page.evaluate(() => window.received.find(m => m.type === 'sentence')?.cue);
    assert(cue, '未收到实时答疑首句');
    await board.getByText(cue.board[0].label, { exact: true }).waitFor();
  } else await board.getByText(previewNote, { exact: true }).waitFor();
  await page.getByText('正在播报', { exact: true }).waitFor();
  await page.waitForFunction(previous => window.playedChunks > previous, chunks);
  const preview = await page.evaluate(() => {
    const sentence = window.received.find(m => m.type === 'sentence');
    return { index: sentence?.index, finalized: window.received.some(m => m.type === 'snapshot' && m.actionId === sentence?.actionId) };
  });
  if (!liveReply) {
    assert.deepEqual(preview, { index: 0, finalized: false });
    assert.equal(await board.getByText(restNote, { exact: true }).count(), 0);
    replyGate.resolve();
    await board.getByText(restNote, { exact: true }).waitFor();
    console.log('PASS spoken preview before final snapshot');
  }
  const resume = page.getByText(/^正在续播/);
  await resume.waitFor();
  const offset = Number((await resume.innerText()).match(/第 ([\d.]+) 秒/)?.[1]);
  assert(offset > 0 && offset < stopped && stopped - offset < 1, '续播应回到第二段的中断位置附近');
  assert.equal(await board.innerText(), before);
  console.log(browser.version(), 'PASS interrupt, frozen board, resume', { stopped, offset });
  if (liveReply) {
    assert(firstPcm && modelFinished && firstSentence && askStarted && calls.tts === spokenReplies.length);
    console.log('PASS DeepSeek to streaming TTS', { firstSentenceMs: firstSentence - askStarted,
      modelDoneMs: modelFinished - askStarted, firstPcmMs: firstPcm - askStarted, heardBeforeSnapshot: !preview.finalized });
  }

  const check = await confirmation('main-3');
  assert.equal(check.cue.kind, 'question');
  assert.equal(check.cue.id, 'check-1');
  await confirmation(check.cue.id);
  await page.evaluate(() => window.speak());
  const repeated = await confirmation(check.cue.id, 1);
  assert.equal(repeated.question, check.question);
  assert.equal(repeated.latestAnswer, null);
  await page.evaluate(replay => window.speak(replay), live ? { data: Buffer.concat(pcm).toString('base64'), rate } : null);
  await page.getByText('理解检查通过', { exact: true }).waitFor();
  const { sent, received } = await page.evaluate(() => ({ sent: window.sent, received: window.received }));
  const actions = sent.filter(m => m.type === 'action').map(m => m.envelope);
  assert.deepEqual(fallback, []);
  assert.equal(sent.filter(m => m.type === 'tts.start' && m.cueId === 'main-2').length, 1, '完整缓存的第二段续播不能重复合成');
  assert.equal(received.filter(m => m.type === 'asr.final').length, 3);
  assert(received.some(m => m.type === 'asr.partial'));
  assert.deepEqual(received.filter(m => m.type === 'error'), []);
  const played = actions.filter(a => a.action.type === 'played').map(a => a.cueId);
  assert.deepEqual(played.filter(id => id.startsWith('main-')), ['main-1', 'main-2', 'main-3']);
  assert.deepEqual(played.filter(id => id.startsWith('check-')), [check.cue.id, check.cue.id]);
  const spoken = actions.filter(a => a.action.text).map(a => a.action);
  assert.deepEqual(spoken.slice(0, 2), [{ type: 'ask', text: first }, { type: 'ask', text: help }]);
  assert.equal(spoken.length, 3);
  assert.equal(spoken[2].type, 'answer');
  assert.match(spoken[2].text, /计量.*金额/);
  assert.deepEqual(calls, { deepseek: Number(liveReply), tts: liveReply ? spokenReplies.length : Number(live), asr: Number(live) });
  console.log('PASS voice clarification preserves question, voice answer passes check');
} finally {
  audioGate.resolve();
  replyGate.resolve();
  console.log('external calls', calls);
  await browser.close();
  server.close();
}
