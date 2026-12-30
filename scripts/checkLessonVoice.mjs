import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { chromium } from 'playwright-core';
import { demoLessonModel } from '../server/lessons/model.ts';
import { createLessonRouter } from '../server/routes/lessons.ts';
import { createVolcengineVoice, demoLessonVoice } from '../server/voice/lessonVoice.ts';
import { demoDocuments } from '../src/data/demoDocuments.ts';

// No external calls by default. In live mode only the second segment is synthesized.
// The exact buffer played by Edge is fed back as a synthetic answer on the last turn.
const live = process.argv.includes('--live');
if (live) process.loadEnvFile();
const cloud = live && createVolcengineVoice({
  apiKey: process.env.VOICE_API_KEY, speaker: process.env.VOICE_TTS_SPEAKER,
  asrProfile: process.env.VOICE_ASR_PROFILE, ttsProfile: process.env.VOICE_TTS_PROFILE,
});
if (live) assert(cloud.mode === 'live' && cloud.stream, '需配置豆包合成与流式识别');
const calls = { tts: 0, asr: 0 };
const first = '为什么要先确认？';
const help = '能换个例子说说现在这一步吗？';
const answer = '这一步是会计计量，因为要确定资产入账的金额。';
const transcripts = [first, help, answer];
const voice = {
  ...demoLessonVoice,
  async synthesize(text, signal) {
    if (!cloud || text !== answer) return demoLessonVoice.synthesize(text, signal);
    assert.equal(calls.tts, 0);
    calls.tts++;
    const started = Date.now();
    const wav = await cloud.synthesize(answer, signal);
    console.log('TTS ms', Date.now() - started, 'chars', answer.length);
    return wav;
  },
  stream(signal, partial) {
    const transcript = transcripts.shift();
    assert(transcript);
    if (cloud && transcript === answer) {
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
      write(pcm) { voiced ||= pcm.some(byte => byte !== 0); },
      finish() { complete(voiced ? transcript : ''); },
    };
  },
};
const secret = randomUUID();
const allowed = req => req.headers.cookie === 'test=' + secret;
const model = { ...demoLessonModel, async plan(...args) {
  const plan = await demoLessonModel.plan(...args);
  plan.segments[1].narration = answer;
  return plan;
} };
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
  page.setDefaultTimeout(live ? 45000 : 15000);
  await page.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  await page.addInitScript(() => {
    // A tone goes only to an isolated MediaStream, never to a speaker.
    navigator.mediaDevices.getUserMedia = async () => {
      const mic = new AudioContext();
      await mic.resume();
      const sink = mic.createMediaStreamDestination();
      window.speak = replay => {
        if (replay) {
          const student = mic.createBufferSource();
          student.buffer = window.lessonAudio;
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
    window.offsets = [];
    proto.start = function (...args) {
      window.lessonAudio ??= this.buffer;
      window.offsets.push(args[1] ?? 0);
      const began = this.context.currentTime;
      window.elapsed = () => this.context.currentTime - began;
      return start.apply(this, args);
    };
    proto.stop = function (...args) {
      window.stopped = window.elapsed();
      return stop.apply(this, args);
    };
  });
  const actions = [];
  page.on('request', req => {
    if (req.url().endsWith('/actions')) actions.push(req.postDataJSON());
  });
  const confirmation = cue => page.waitForResponse(res => {
    if (!res.url().endsWith('/actions')) return false;
    const { action, cueId } = res.request().postDataJSON();
    return action.type === 'played' && cueId === cue;
  }).then(res => res.json());
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.goto(base);
  await page.locator('input[type=file]').first().setInputFiles({
    name: '会计.md', mimeType: 'text/markdown', buffer: Buffer.from(demoDocuments[0].content),
  });
  await page.getByRole('tab', { name: '互动讲解' }).click();
  await page.locator('#lesson-goal').fill('讲解会计的确认、计量和传递');
  await click('开始讲解');
  await click('本段已读完');
  const board = page.getByRole('region', { name: '课堂板书' });
  await board.getByText('从经济事项到决策信息', { exact: true }).waitFor();
  const before = await board.innerText();
  await click('开启麦克风');
  await page.getByRole('button', { name: '关闭麦克风' }).waitFor();
  await click('开启声音');
  await page.waitForFunction(() => window.elapsed?.() > 1.2);
  await page.evaluate(() => window.speak());
  await page.getByText('正在听你说…', { exact: true }).waitFor();
  assert.equal(await board.innerText(), before);
  const stopped = await page.evaluate(() => window.stopped);
  assert(stopped > 1 && stopped < 3);
  await page.waitForFunction(() => window.offsets.length >= 3);
  const offsets = await page.evaluate(() => window.offsets);
  assert.deepEqual(offsets.slice(0, 2), [0, 0]);
  assert(offsets[2] > 0 && offsets[2] < stopped && stopped - offsets[2] < 1, '续播应回到第二段的中断位置附近');
  await page.getByText(/^正在续播/).waitFor();
  assert.equal(await board.innerText(), before);
  console.log(browser.version(), 'PASS interrupt, frozen board, reply, resume', { stopped, offsets });

  const check = await confirmation('main-3');
  assert.equal(check.cue.kind, 'question');
  assert.equal(check.cue.id, 'check-1');
  await confirmation(check.cue.id);
  await page.evaluate(() => window.speak());
  const repeated = await confirmation(check.cue.id);
  assert.equal(repeated.question, check.question);
  assert.equal(repeated.latestAnswer, null);
  await page.evaluate(replay => window.speak(replay), live);
  await page.getByText('理解检查通过', { exact: true }).waitFor();
  const played = actions.filter(a => a.action.type === 'played').map(a => a.cueId);
  assert.deepEqual(played.filter(id => id.startsWith('main-')), ['main-1', 'main-2', 'main-3']);
  assert.deepEqual(played.filter(id => id.startsWith('check-')), [check.cue.id, check.cue.id]);
  const spoken = actions.filter(a => a.action.text).map(a => a.action);
  assert.deepEqual(spoken.slice(0, 2), [{ type: 'ask', text: first }, { type: 'ask', text: help }]);
  assert.equal(spoken.length, 3);
  assert.equal(spoken[2].type, 'answer');
  assert.match(spoken[2].text, /计量.*金额/);
  assert.deepEqual(calls, { tts: Number(live), asr: Number(live) });
  console.log('PASS voice clarification preserves question, voice answer passes check');
} finally {
  console.log('external voice calls', calls);
  await browser.close();
  server.close();
}
