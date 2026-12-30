import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { chromium } from 'playwright-core';
import { createLessonRouter } from '../server/routes/lessons.ts';
import { createPdfVisionRouter } from '../server/routes/pdfVision.ts';
import { deepSeekLessonModel } from '../server/lessons/model.ts';
import { createArkVision } from '../server/models/arkVision.ts';
import { createVolcengineVoice } from '../server/voice/lessonVoice.ts';
import { fixture, olsPdf, scan } from './olsFixture.mjs';

const live = process.argv.includes('--live');
const liveVision = live && !process.argv.includes('--fixture-vision');
const calls = { vision:0, deepseek:0 };
const started = Date.now();
const request = globalThis.fetch;
if (live) {
  process.loadEnvFile();
  assert(process.env.MODEL_API_KEY && (!liveVision || process.env.VISION_API_KEY), '缺少模型配置');
  globalThis.fetch = async (url, init) => {
    const kind = url === 'https://api.deepseek.com/chat/completions' ? 'deepseek'
      : url === 'https://ark.cn-beijing.volces.com/api/v3/chat/completions' ? 'vision' : null;
    assert(kind && calls[kind] < (kind === 'vision' ? Number(liveVision) : 6), '未授权的服务或超出本次限额');
    calls[kind]++;
    const callNumber = calls[kind];
    const payload = JSON.parse(init.body);
    const start = Date.now();
    console.log(kind, callNumber, payload.model, payload.tool_choice?.function.name);
    const response = await request(url, { ...init, redirect:'error' });
    if (response.ok) {
      void response.clone().text().then(text => {
        const usage = text.match(/"usage"\s*:\s*\{[^}]*?"prompt_tokens"\s*:\s*(\d+)/);
        const total = text.match(/"total_tokens"\s*:\s*(\d+)/);
        console.log(kind, callNumber, 'ms', Date.now()-start, 'input', usage?.[1] ?? '?', 'total', total?.[1] ?? '?');
      }).catch(() => {});
    }
    return response;
  };
}
const vision = liveVision ? createArkVision({ apiKey: process.env.VISION_API_KEY, model: process.env.VISION_MODEL })
  : { transcribe: async () => scan };
let replyFinishedAt;
const model = {
  ...(live ? deepSeekLessonModel : fixture),
  async reply(input, signal, emit) {
    if (live) {
      const answer = await deepSeekLessonModel.reply(input, signal, emit);
      replyFinishedAt = Date.now();
      return answer;
    }
    const answer = await fixture.reply();
    if (!emit) return answer;
    const [first, second] = answer.narration.split(/(?<=。)/u);
    const extra = { kind:'note', id:'second', label:'相同的列不能唯一确定系数' };
    emit({ ...answer, narration:first });
    // Hold the remainder until the actual React view renders the first sentence.
    await page.locator('.lesson-cue').filter({ hasText:first }).waitFor();
    signal.throwIfAborted();
    emit({ ...answer, narration:second, board:[extra] });
    replyFinishedAt = Date.now();
    return { ...answer, board:[...answer.board, extra] };
  },
};
const app = express();
const secret = randomUUID();
const allowed = req => req.headers.cookie === 'ols-test=' + secret;
app.use((req, res, next) => allowed(req) ? next() : res.sendStatus(403));
app.get('/api/account/session', (_, res) => res.json({ enabled:false }));
app.use(createPdfVisionRouter(vision));
app.use(express.json({limit:'512kb'}));
const router = createLessonRouter({ model, voice:createVolcengineVoice({}), acquire:() => () => {}, authorize:async req => allowed(req) });
app.use(router);
app.use(express.static('dist'));
const browser = await chromium.launch(process.env.BROWSER_PATH ? { executablePath:process.env.BROWSER_PATH } : { channel:'msedge' });
const server = app.listen(0, '127.0.0.1');
router.attachSpeech(server);
await once(server, 'listening');
const page = await browser.newPage({ viewport:{width:1440,height:940}, permissions:[] });
const origin = 'http://127.0.0.1:' + server.address().port;
await page.context().addCookies([{ name:'ols-test', value:secret, url:origin, httpOnly:true, sameSite:'Strict' }]);
await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
page.setDefaultTimeout(15000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const commands = new EventEmitter();
page.on('websocket', socket => {
  if (!socket.url().endsWith('/live')) return;
  const pending = new Map();
  socket.on('framesent', ({ payload }) => {
    if (typeof payload !== 'string') return;
    const message = JSON.parse(payload);
    if (message.type !== 'action') return;
    const { actionId, turn, action } = message.envelope;
    pending.set(actionId, { type:action.type, turn, start:Date.now(), sentences:[] });
  });
  socket.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string') return;
    const frame = JSON.parse(payload);
    const trace = pending.get(frame.actionId);
    if (!trace) return;
    if (frame.type === 'sentence') {
      trace.sentences.push({ ...frame, at:Date.now() });
    } else if (frame.type === 'snapshot' || frame.type === 'error') {
      pending.delete(frame.actionId);
      commands.emit(trace.type, { trace, frame, end:Date.now() });
    }
  });
});
page.on('response', response => {
  if (response.url().endsWith('/actions') && response.request().method() === 'POST') {
    commands.emit(response.request().postDataJSON().action.type, { response });
  }
});
const button = name => page.getByRole('button', {name, exact:true});
async function command(name, type) {
  const [[{ response, trace, frame, end }]] = await Promise.all([
    once(commands, type, { signal:AbortSignal.timeout(95000) }), button(name).click(),
  ]);
  if (response) {
    console.log(type, 'HTTP fallback, no streamed sentences');
    if (!response.ok()) throw new Error(name + ' HTTP ' + response.status() + ' ' + (await response.json()).message);
    return response.json();
  }
  if (frame.type === 'error') throw new Error(name + ' WebSocket ' + frame.message);
  const { lesson } = frame;
  assert.equal(lesson.turn, trace.turn + 1);
  const { sentences, start } = trace;
  if (type === 'ask') {
    if (!sentences.length) console.log('ask WebSocket snapshot only, no streamed sentences');
    else {
      const first = sentences[0].at;
      console.log('ask WebSocket', { sentences:sentences.length, firstMs:first-start, modelDoneMs:replyFinishedAt-start,
        snapshotMs:end-start, browserReceivedBeforeModelDone:first < replyFinishedAt });
      sentences.forEach((s, i) => {
        assert.equal(s.index, i);
        assert.equal(s.turn, lesson.turn);
        assert.equal(s.cue.id, lesson.cue.id);
        assert.equal(s.cue.kind, 'reply');
        review({ cue:s.cue }, false);
      });
      assert.deepEqual(sentences.map(s => s.cue.narration), lesson.cue.speechParts);
      assert.equal(lesson.cue.speechParts.join(''), lesson.cue.narration);
      assert.deepEqual(sentences.flatMap(s => s.cue.board), lesson.cue.board);
    }
    if (!live) assert.equal(sentences.length, 2);
  }
  return lesson;
}
async function click(name) {
  if (name === '发送提问') return command(name, 'ask');
  if (name === '提交答案') return command(name, 'answer');
  const endpoint = { '发送并识别 1 页':'**/api/pdf/recognize', '开始讲解':'**/api/lessons' }[name];
  if (!endpoint) return button(name).click();
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith(endpoint.slice(2)) && r.request().method() === 'POST', { timeout:95000 }),
    button(name).click(),
  ]);
  if (!response.ok()) throw new Error(name + ' HTTP ' + response.status() + ' ' + (await response.json()).message);
  return response.json();
}
// Only the synthetic classroom's student-facing text is used for manual review.
function review(lesson, print = live) {
  if (print) console.log(lesson.cue.id, lesson.cue.narration);
  for (const { evidence, quote } of lesson.cue.citations) {
    assert.equal(evidence.page, 2);
    assert(evidence.text.includes(quote));
  }
}
const visible = selector => page.locator(selector).first().waitFor();
const board = '.lesson-panel > .lesson-board';
const main = '本段已读完';
const feedback = '反馈已读完';
async function checkSave() {
  // Hold the actual Web Lock so the read immediately after click deterministically races persistence.
  await page.evaluate(() => new Promise(acquired => {
    void navigator.locks.request('study-workspace-write', () => new Promise(release => {
      window.releaseSave = release;
      acquired();
    }));
  }));
  await click('保存资料与笔记');
  await button('正在保存…').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('study-workspace-v1')), null);
  await page.evaluate(() => window.releaseSave());
  await page.waitForFunction(() => {
    const saved = JSON.parse(localStorage.getItem('study-workspace-v1') ?? 'null');
    return saved?.revision && saved.documents[0]?.pdfLayout?.[2] &&
      saved.notes[saved.documents[0].id]?.includes('#study-pdf?') && saved.notes[saved.documents[0].id].includes('$$');
  });
  await page.getByText('全部笔记已保存到当前浏览器', {exact:true}).first().waitFor();
  console.log('save: null while pending, committed with note + layout');
}
async function checkCrop() {
  await click('框选识别');
  const layer = page.locator('.pdf-crop');
  await layer.scrollIntoViewIfNeeded();
  const rect = await layer.boundingBox();
  await page.mouse.move(rect.x+rect.width*.07,rect.y+rect.height*.26);
  await page.mouse.down();
  await page.mouse.move(rect.x+rect.width*.68,rect.y+rect.height*.37);
  await page.mouse.up();
  const endpoint = '**/api/pdf/recognize';
  await page.route(endpoint, route => route.fulfill({status:502,json:{message:'模拟识别失败'}}), {times:1});
  const sent = page.waitForRequest('**/api/pdf/recognize');
  await click('发送并识别选区');
  const image = (await sent).postDataBuffer();
  const dimensions = await page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(data)], {type:'image/jpeg'}));
    return [bitmap.width, bitmap.height];
  }, [...image]);
  assert(dimensions[0] > 1000 && dimensions[0] < 1200 && dimensions[1] > 220 && dimensions[1] < 260);
  await visible('.pdf-review [role=alert]');
  await page.route(endpoint, async route => {
    await button('停止识别').waitFor();
    await click('停止识别');
    await route.abort().catch(() => {});
  }, {times:1});
  await click('发送并识别选区');
  await button('发送并识别选区').waitFor();
  await click('发送并识别选区');
  await click('丢弃草稿');
  console.log('crop JPEG, failure, abort, retry', dimensions);
}
try {
  console.log(browser.version(), live ? 'live' : 'offline');
  await page.goto(origin);
  await page.locator('input[type=file]').first().setInputFiles({ name:'OLS.pdf', mimeType:'application/pdf', buffer:await olsPdf(page) });
  await button('识别文字').waitFor();
  await click('下一页');
  await click('识别文字');
  await click('发送并识别 1 页');
  await visible('.pdf-review-block');
  const types = await page.locator('.pdf-review-block select:first-child').evaluateAll(list => list.map(el => el.value));
  console.log('vision', types);
  const formula = page.locator('.pdf-review-block textarea').nth(types.indexOf('formula'));
  assert(types.includes('formula') && types.includes('table'));
  const recognized = await formula.inputValue();
  const table = await page.locator('.pdf-review-block textarea').nth(types.indexOf('table')).inputValue();
  console.log('table matches X and y', /X.*设计矩阵/.test(table), /y.*因变量/.test(table));
  console.log('formula contains inverse, transpose, beta', /-1/.test(recognized), /T|top|prime/.test(recognized), /beta|β/.test(recognized));
  await formula.fill(recognized.trim() + ' ');
  if (types.includes('annotation')) await page.getByLabel('批注关联内容').first().selectOption(String(types.indexOf('formula')));
  await click('确认使用');
  await visible('.pdf-text .katex');
  await visible('.pdf-text table');
  await page.locator('.pdf-text .material-block:has(.material-actions) .katex-html').first().click();
  const initial = await click('开始讲解');
  assert.equal(initial.total, 3);
  const formulaBody = text => text.trim().replace(/^\$+|\$+$/g, '').trim();
  assert.equal(formulaBody(initial.cue.citations[0].quote), formulaBody(recognized));
  review(initial);
  await button(main).waitFor();
  await visible(board + ' .katex');
  await click(main);
  await visible(board + ' ol .katex');
  await visible('.material-hit');
  const derivation = await page.locator(board).innerText();
  if (!live) {
    await page.getByRole('tab', { name: '我的笔记' }).click();
    await page.getByRole('tab', { name: '互动讲解' }).click();
    await button(main).waitFor();
    assert.equal(await page.locator(board).innerText(), derivation);
  }
  assert(await page.locator(board + ' ol li').count() >= 2);
  assert.match(derivation, /正规方程|一阶|求导|梯度|正交|法方程|偏导|求偏导/);
  if (live) console.log('derivation', derivation.slice(0, 800));
  assert.equal(await page.locator(board + ' .katex-error').count(), 0);
  await click('原版');
  await visible('.source-box');
  const position = () => page.locator('.source-box').first().getAttribute('style');
  const before = await position();
  await click('放大');
  await page.getByText('125%', {exact:true}).waitFor();
  assert.equal(before, await position());
  console.log('scan highlight', before);
  await click('打断讲解');
  await button('继续讲解').waitFor();
  assert.equal(await page.locator(board).innerText(), derivation);
  await page.locator('#lesson-input').fill('板书最后一步为什么需要列满秩？如果不满足会怎样？');
  const reply = await click('发送提问');
  review(reply);
  await button(feedback).waitFor();
  assert.match(reply.cue.narration, /秩|可逆|求逆|逆矩阵|线性无关/);
  assert.match(reply.cue.narration, /唯一|不可逆|没有逆|奇异|无法求逆|不能求逆|不一定.*逆|无穷多|多个解/);
  assert.notEqual(await page.locator(board).innerText(), derivation);
  await click(feedback);
  await button(main).waitFor();
  assert.equal(await page.locator(board).innerText(), derivation);
  await click('将本段和板书加入笔记');
  await click(main);
  await page.getByText(/^第 3 \/ /).first().waitFor();
  await click(main);
  await button('提交答案').waitFor();
  const question = await page.locator('.lesson-cue').innerText();
  if (live) console.log('check', question);
  await page.locator('#lesson-input').fill('样本量大就一定可逆，两列完全相同也可以。');
  const graded = await click('提交答案');
  review(graded);
  assert.equal(graded.latestAnswer.verdict, 'needs_practice');
  assert.equal(graded.question, null);
  await button(feedback).waitFor();
  assert.match(graded.cue.narration, /共线|相关|相同|重复|秩|可逆/);
  await click(feedback);
  await button('提交答案').waitFor();
  const followUp = await page.locator('.lesson-cue').innerText();
  assert.notEqual(followUp, question);
  if (live) console.log('follow-up', followUp);
  console.log('interruption, reply, resume, remediation and second question passed');
  if (!live) {
    await click('跳过检查');
    await click('再练几题');
    await button('生成练习').waitFor();
    assert((await page.getByLabel('考查重点（可选）').inputValue()).trim().length > 0);
    assert.equal(await page.getByLabel('起始页').last().inputValue(), '2');
    assert.equal(await page.getByLabel('结束页').last().inputValue(), '2');
    await click('返回讲解');
    await button('再练几题').waitFor();
    console.log('PASS classroom to optional practice with original page, topic and return');
  }
  await checkSave();
  await page.reload();
  await page.getByRole('tab',{name:'我的笔记'}).click();
  await click('笔记');
  await visible('.note-reading-page .katex');
  await page.locator('.note-reading-page a[href^="#study-pdf"]').first().click();
  await visible('.source-box');
  assert.equal(await page.getByLabel('跳转页码').inputValue(), '2');
  await click('文字');
  await visible('.material-hit');
  await visible('.pdf-text .katex');
  await click('原版');
  if (!live) {
    await checkCrop();
    await click('下一页');
    await click('文字');
    await click('讲解公式');
    await click('开始讲解');
    await button(main).waitFor();
    await click('原版');
    await visible('.source-box');
    assert.equal(await page.getByLabel('跳转页码').inputValue(), '3');
    await click('停止课堂');
    await button('开始讲解').waitFor();
    const row = value => '|' + Array(14).fill(value).join('|') + '|';
    const markdown = ['# OLS', '$$\n' + 'x_i^2+'.repeat(60) + '1\n$$', [row('列'),row('---'),row('1234')].join('\n')].join('\n\n');
    await page.locator('#documents-file').setInputFiles({name:'OLS.md',mimeType:'text/markdown',buffer:Buffer.from(markdown)});
    await visible('.reader .katex-display');
    await visible('.reader table');
    for (const width of [1440, 390]) {
      await page.setViewportSize({width, height:900});
      const overflow = await page.locator('.reader').evaluate(el => ({
        panel:el.scrollWidth - el.clientWidth,
        page:document.documentElement.scrollWidth - window.innerWidth,
        table:el.querySelector('table').parentElement.scrollWidth > el.querySelector('table').parentElement.clientWidth,
      }));
      assert(overflow.panel <= 1 && overflow.page <= 1 && overflow.table, JSON.stringify(overflow));
    }
    await page.setViewportSize({width:1440,height:940});
    await page.locator('.reader table td').first().click();
    await page.getByText('选中的表格', {exact:true}).waitFor();
    await click('开始讲解');
    await button(main).waitFor();
    console.log('Markdown table lesson, wide tables and long math at 390 / 1440 passed');
  }
  assert.deepEqual(errors, []);
  console.log('PASS: reload, citation and PDF localization');
} catch (error) {
  console.error(errors, await page.locator('[role=alert]:visible').allTextContents());
  if (!live) console.error((await page.locator('body').innerText()).slice(0,900));
  throw error;
} finally {
  console.log({calls, elapsedMs:Date.now()-started});
  await browser.close();
  server.close();
}
