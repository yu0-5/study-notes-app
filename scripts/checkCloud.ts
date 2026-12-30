import assert from 'node:assert/strict';
import { createAgentInput } from '../src/utils/agentInput.js';
import { randomUUID } from 'node:crypto';
import { readdir, rmdir, unlink, utimes } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { chromium, type Page } from 'playwright-core';
import { unpackAudio, type LiveClientMessage, type LiveServerMessage } from '../shared/lessonLive.js';
import { demoDocuments } from '../src/data/demoDocuments.js';
import { olsPdf } from './olsFixture.mjs';
import { checkKnowledge } from './checkKnowledge.js';

if (new URL(process.env.DATABASE_URL!).host !== '127.0.0.1:55439') throw new Error('只允许独立验收库');
const files = resolve('.study-data/test/files');
if (process.env.STUDY_FILE_ROOT !== files) throw new Error('只允许独立验收目录');
const db = new PrismaClient();
const email = 'test-' + randomUUID() + '@example.org';
const other = 'other-' + email;
const password = randomUUID();
let port = '0';
let base = '';
async function start() {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    windowsHide: true, env: { ...process.env, DEMO_MODE: '1', STUDY_GUEST: '0', STUDY_SERVE_WEB: '1',
      STUDY_API_PORT: port, MODEL_API_KEY: '', VISION_API_KEY: '', VOICE_API_KEY: '', NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    child.once('exit', () => reject(new Error('后端未启动')));
    child.stdout.on('data', data => {
      const match = String(data).match(/127\.0\.0\.1:(\d+)/);
      if (match) { port = match[1]; base = 'http://127.0.0.1:' + port; resolve(); }
    });
  });
  return async () => { if (child.exitCode === null) { child.kill(); await once(child, 'exit'); } };
}
const browser = await chromium.launch(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'msedge' });
let stop = await start();
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
const account = (p: Page) => p.locator('.account-trigger').click();
async function login(page: Page, register: boolean) {
  await page.goto(base);
  if (register) await button(page, '创建账号').click();
  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码').fill(password);
  await button(page, register ? '注册并登录' : '登录').click();
  await page.locator('.app-rail').waitFor();
}
try {
  const a = await browser.newPage();
  const b = await browser.newPage();
  for (const p of [a,b]) {
    p.setDefaultTimeout(10000);
    p.on('pageerror', e => console.error(e.message));
    await p.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  }
  assert.equal((await fetch(base + '/api/workspace')).status, 401);
  assert.equal((await fetch(base + '/api/account/register', { method: 'POST' })).status, 403);
  await login(a, true);
  const { user } = await (await a.request.get(base + '/api/account/session')).json();
  const headers = { 'X-Study-Client': '1', 'X-Study-User': user.id };
  const cookies = await a.context().cookies(base + '/api/');
  assert.ok(cookies.some(c => c.name === 'study_sid' && c.httpOnly && c.sameSite === 'Strict'));
  const auth = async (action: string, email: string, password: string) => fetch(base + '/api/account/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Study-Client': '1' }, body: JSON.stringify({ email, password }),
  });
  assert.equal((await auth('register', email, password)).status, 409);
  assert.equal((await auth('login', email, password + '!')).status, 401);
  const second = await auth('register', other, password);
  const foreign = (await second.json()).user;
  const foreignHeaders = { ...headers, 'X-Study-User': foreign.id, cookie: second.headers.get('set-cookie')!.split(';')[0] };
  assert.equal((await fetch(base + '/api/workspace', { headers: { ...foreignHeaders, 'X-Study-User': user.id } })).status, 401);
  console.log('PASS registration, password verification, cookie flags, stale identity');

  const demo = demoDocuments[0];
  const day = '2026-12-21';
  const quote = '确认、计量和传递';
  const source = { evidenceId: 'e', documentId: demo.id, title: demo.title, contentHash: 'a'.repeat(64),
    chunkId: 'c', start: 0, end: quote.length, text: quote, lineStart: 1, lineEnd: 1 };
  const seed = {
    revision: 4, documents: [demo, { id: 'pdf', format: 'pdf' as const, content: '\f\fOLS', title: '合成 PDF' }],
    notes: { [demo.id]: '迁移前的笔记' },
    cards: [{ id: randomUUID(), documentId: demo.id, front: '步骤', back: quote, quote }],
    plan: { goal: '学会会计', start: day, deadline: day, dailyMinutes: 15,
      units: [{ id: 'u1', stage: 'learn', day, documentId: demo.id }] },
    mistakes: [{ picked: 'B', question: { stem: '第一步', answer: 'A', options: ['确认','计量','传递','其他'],
      explanation: '先确认', quote, evidence: source } }],
  };
  const pdf = await olsPdf(a);
  await a.evaluate(async ({ seed, bytes }) => {
    localStorage.setItem('study-workspace-v1', JSON.stringify(seed));
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('study-pdf-v1', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('originals');
      open.onsuccess = () => {
        const tx = open.result.transaction('originals', 'readwrite');
        tx.objectStore('originals').put(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), 'pdf');
        tx.oncomplete = () => { open.result.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
  }, { seed, bytes: [...pdf] });
  await account(a);
  a.once('dialog', d => d.accept());
  await Promise.all([a.waitForEvent('load'), button(a, '从本机迁移').click()]);
  await a.locator('.home-document').first().waitFor();
  assert.equal(await a.evaluate(() => JSON.parse(localStorage.getItem('study-workspace-v1')!).revision), 4);
  const workspace = async (p: Page) => (await p.request.get(base + '/api/workspace', { headers })).json();
  const initial = await workspace(a);
  assert.equal(initial.revision, 1);
  for (const key of ['notes','plan','cards','mistakes','documents'] as const) assert.deepEqual(initial[key], seed[key]);
  const repeat = await a.request.put(base + '/api/workspace/migrate', { headers, data: seed });
  assert.equal((await repeat.json()).status, 'already');
  const original = await a.request.get(base + '/api/workspace/pdf/pdf', { headers });
  assert.equal(original.status(), 200);
  assert.ok((await original.body()).equals(pdf));
  assert.equal((await fetch(base + '/api/workspace/pdf/pdf', { headers: foreignHeaders })).status, 404);
  assert.deepEqual((await (await fetch(base + '/api/workspace', { headers: foreignHeaders })).json()).documents, []);
  const staged = await a.request.post(base + '/api/workspace/pdf', { headers: { ...headers, 'Content-Type': 'application/pdf' }, data: pdf });
  assert.equal(staged.status(), 201);
  const { key } = await staged.json();
  const claim = await fetch(base + '/api/workspace', { method: 'PUT',
    headers: { ...foreignHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...seed, revision: 0, uploads: { pdf: key } }) });
  assert.equal(claim.status, 422);
  const dir = join(files, user.id);
  for (const name of await readdir(dir)) await utimes(join(dir, name), new Date(0), new Date(0));
  await workspace(a);
  assert.equal((await readdir(dir)).length, 1);
  assert.equal((await a.request.get(base + '/api/workspace/pdf/pdf', { headers })).status(), 200);
  console.log('PASS one-time migration, local preservation, notes, plan, cards, mistakes, PDF ownership');

  assert.equal((await a.request.post(base + '/api/workspace/recent/pdf', { headers })).status(), 204);
  await login(b, false);
  assert.equal(await b.locator('.home-document').first().getAttribute('aria-label'), '合成 PDF');
  for (const p of [a,b]) {
    await button(p, demo.title).click();
    await p.getByRole('tab', { name: '我的笔记' }).click();
    assert.equal(await p.locator('.note-editor').inputValue(), '迁移前的笔记');
  }
  async function edit(p: Page, text: string, code: number) {
    const saved = p.waitForResponse(r => r.url().endsWith('/api/workspace/notes') && r.request().method() === 'PATCH');
    await p.locator('.note-editor').fill(text);
    assert.equal((await saved).status(), code);
  }
  const invalid = await a.request.patch(base + '/api/workspace/notes', { headers, data: { revision: 1, notes: { missing: 'x' } } });
  assert.equal(invalid.status(), 404);
  assert.equal((await workspace(a)).revision, 1);
  assert.equal((await workspace(a)).recent[0], demo.id);
  await edit(a, '设备 A 自动保存', 200);
  await edit(b, '设备 B 的旧草稿', 409);
  await b.getByText('有冲突', { exact: true }).waitFor();
  assert.equal(await b.locator('.note-editor').inputValue(), '设备 B 的旧草稿');
  assert.equal((await workspace(b)).notes[demo.id], '设备 A 自动保存');
  await b.reload();
  await b.getByRole('tab', { name: '我的笔记' }).click();
  assert.equal(await b.locator('.note-editor').inputValue(), '设备 A 自动保存');
  console.log('PASS second device, autosave, stale revision rejected, draft retained, reload');

  await a.getByRole('tab', { name: '快速解答' }).click();
  await a.getByRole('textbox', { name: '学习诉求' }).fill('讲解会计的确认、计量和传递');
  await button(a, '发送').click();
  await a.locator('.agent-completed').waitFor();
  assert.equal(await a.locator('.study-metrics,.agent-steps').count(), 0);
  await a.getByRole('button', { name: /分步讲解这个问题/ }).click();
  assert.equal(await a.locator('#lesson-goal').inputValue(), '讲解会计的确认、计量和传递');
  const spoken: Extract<LiveClientMessage, { type: 'tts.start' }>[] = [];
  const completed: number[] = [];
  const packets = new Map<number, number>();
  a.on('websocket', socket => {
    if (!socket.url().endsWith('/live')) return;
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const message: LiveClientMessage = JSON.parse(payload);
      if (message.type === 'tts.start') spoken.push(message);
    });
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') {
        const message: LiveServerMessage = JSON.parse(payload);
        if (message.type === 'tts.end') completed.push(message.streamId);
      } else {
        const { streamId } = unpackAudio(payload);
        packets.set(streamId, (packets.get(streamId) ?? 0) + 1);
      }
    });
  });
  await button(a, '开始讲解').click();
  await button(a, '本段已读完').click();
  await a.locator('.lesson-header').getByText(/第 2/).waitFor();
  await a.bringToFront();
  let httpAudioCount = 0;
  a.on('response', response => {
    if (response.url().includes('/api/lessons/') && response.headers()['content-type']?.startsWith('audio/')) httpAudioCount++;
  });
  // Observe the first device clock only. Each subsequent source is a short PCM frame.
  const elapsed = await a.evaluateHandle(() => {
    const proto = AudioBufferSourceNode.prototype;
    const start = proto.start;
    const clock: { context?: BaseAudioContext; began: number } = { began: 0 };
    proto.start = function (...args) {
      proto.start = start;
      clock.context = this.context;
      clock.began = this.context.currentTime;
      return start.apply(this, args);
    };
    return clock;
  });
  await button(a, '开启声音').click();
  await a.getByText('正在播报', { exact: true }).waitFor();
  await a.waitForFunction(clock => clock.context && clock.context.currentTime - clock.began > 1.1, elapsed);
  await elapsed.dispose();
  assert.deepEqual(spoken.map(item => item.index), [0, 1]);
  assert.deepEqual(completed, spoken.map(item => item.streamId));
  assert.ok(completed.every(id => (packets.get(id) ?? 0) > 1));
  await a.getByRole('tab', { name: '我的笔记' }).click();
  await a.getByRole('tab', { name: '互动讲解' }).click();
  await button(a, '继续播放').click();
  const resumed = await a.getByText(/^正在续播/).innerText();
  assert.ok(Number(resumed.match(/第\s*([\d.]+)\s*秒/)?.[1]) > 0);
  await button(a, '关闭声音').click();
  assert.equal(spoken.length, 2, '续播缓存的两句时不应重新请求合成');
  assert.equal(httpAudioCount, 0);
  console.log('PASS browser Web Audio pause and resume from cached PCM, two streamed demo sentences without HTTP audio');
  const history = (await (await a.request.get(base + '/api/history', { headers })).json()).items;
  const lesson = history.find((h: {kind:string}) => h.kind === 'lesson');
  const report = history.find((h: {kind:string}) => h.kind === 'report');
  assert.ok(lesson && report);
  const unfinished = await a.request.get(base + '/api/history/unfinished', { headers });
  assert.equal((await unfinished.json()).item.id, lesson.id);
  assert.equal((await (await fetch(base + '/api/history/unfinished', { headers: foreignHeaders })).json()).item, null);
  for (const path of ['/api/history/' + report.id, '/api/lessons/' + lesson.id]) {
    assert.equal((await fetch(base + path, { headers: foreignHeaders })).status, 404);
  }
  assert.equal((await fetch(base + '/api/lessons/' + lesson.id + '/reopen', { headers: foreignHeaders, method: 'POST' })).status, 404);
  await a.getByRole('tab', { name: '我的笔记' }).click();
  await a.locator('.note-editor').waitFor();
  await a.getByRole('tab', { name: '互动讲解' }).click();
  await a.locator('.lesson-header').getByText(/第 2/).waitFor();
  await button(a, '首页').click();
  await a.locator('.home-continue').filter({ hasText: '继续课堂' }).click();
  await a.locator('.lesson-header').getByText(/第 2/).waitFor();
  assert.equal((await (await a.request.get(base + '/api/history', { headers })).json()).items.length, history.length);
  console.log('PASS real HTTP and SSE with demo model, history and active lesson isolation');
  await stop();
  stop = await start();
  await b.reload();
  await button(b, '首页').click();
  await b.locator('.home-continue').filter({ hasText: '继续学习' }).click();
  await button(b, '从上次进度继续').waitFor();
  await button(b, '学习历史').click();
  await b.locator('.history-row').filter({ hasText: '研读' }).first().click();
  await b.locator('.history-page article blockquote').first().waitFor();
  await button(b, '返回历史').click();
  await b.locator('.history-row').filter({ hasText: '课堂' }).first().click();
  await button(b, '继续这堂课').click();
  await button(b, '从上次进度继续').click();
  await b.locator('.lesson-header').getByText(/第 2/).waitFor();
  await button(b, '本段已读完').click();
  await b.locator('.lesson-header').getByText(/第 3/).waitFor();
  await button(b, '本段已读完').click();
  await b.locator('#lesson-input').fill('这属于确认');
  await button(b, '提交答案').click();
  await button(b, '反馈已读完').click();
  await b.locator('#lesson-input').fill('确定入账金额属于计量');
  await button(b, '提交答案').click();
  await button(b, '反馈已读完').click();
  await b.getByText('理解检查通过', { exact: true }).waitFor();
  await button(b, '再练几题').click();
  assert.equal(await b.getByLabel('考查重点（可选）').inputValue(), '讲解会计的确认、计量和传递');
  await button(b, '返回讲解').click();
  await b.getByText('理解检查通过', { exact: true }).waitFor();
  assert.equal((await (await b.request.get(base + '/api/history/unfinished', { headers })).json()).item, null);
  console.log('PASS wrong answer, second check, optional practice, returning to the completed lesson');
  console.log('PASS restart, session persistence, report read, lesson restored and advanced');
  await account(b);
  await button(b, '退出登录').click();
  await b.getByLabel('邮箱').waitFor();
  assert.equal((await b.request.get(base + '/api/workspace', { headers })).status(), 401);
  const workspaceA = await workspace(a);
  assert.equal(workspaceA.revision, 2);
  await a.bringToFront();
  await a.getByRole('tab', { name: '我的笔记' }).click();
  await a.locator('.note-editor').fill('会话过期前的草稿');
  await account(a);
  await a.locator('.account-panel').waitFor();
  await db.session.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(0) } });
  assert.equal((await a.request.get(base + '/api/workspace', { headers })).status(), 401);
  await a.evaluate(() => window.dispatchEvent(new Event('focus')));
  const reauth = a.getByRole('dialog', { name: '请重新登录' });
  await reauth.getByLabel('密码').fill(password);
  await reauth.getByRole('button', { name: '登录', exact: true }).click();
  await button(a, '关闭').first().click();
  assert.equal(await a.locator('.note-editor').inputValue(), '会话过期前的草稿');
  await edit(a, '重新登录后保存', 200);
  console.log('PASS per-session logout, expiry with open dialog, draft recovery and resubmission');

  const revision = (await workspace(a)).revision;
  const writes = await Promise.all(['first', 'second'].map(text =>
    a.request.patch(base + '/api/workspace/notes', { headers, data: { revision, notes: { [demo.id]: text } } })));
  assert.deepEqual(writes.map(r => r.status()).sort(), [200, 409]);
  const both = await createAgentInput(demo.id, seed.documents, '讲解会计的确认、计量和传递', []);
  const multi = await a.request.post(base + '/api/lessons', { headers, data: both });
  assert.equal(multi.status(), 201);
  const { lessonId } = await multi.json();
  const save = (data: unknown) => a.request.put(base + '/api/workspace', { headers, data });
  assert.equal((await save({ ...seed, revision: revision + 1, documents: [demo] })).status(), 200);
  assert.equal((await a.request.get(base + '/api/history/' + lessonId, { headers })).status(), 404);
  assert.equal((await a.request.get(base + '/api/history/' + report.id, { headers })).status(), 200);
  assert.equal((await a.request.post(base + '/api/lessons', { headers, data: both })).status(), 409);
  assert.deepEqual(await readdir(dir), []);
  assert.equal((await save({ revision: revision + 2, documents: [], notes: {} })).status(), 200);
  assert.deepEqual((await workspace(a)).recent, []);
  assert.deepEqual((await (await a.request.get(base + '/api/history', { headers })).json()).items, []);
  console.log('PASS concurrent updates, deletion of secondary and primary sources, PDF cleanup');

  await login(b, false);
  const synced = b.waitForResponse(r => r.url().endsWith('/api/workspace') && r.request().method() === 'PUT');
  await b.locator('input[type=file]').first().setInputFiles({ name: '复习.pdf', mimeType: 'application/pdf', buffer: pdf });
  assert.equal((await synced).status(), 200);
  await a.reload();
  await a.locator('.pdf-sheet canvas').first().waitFor();
  assert.equal(await a.locator('.pdf-heading h3').textContent(), '复习');
  assert.equal((await workspace(a)).documents.length, 1);
  console.log('PASS PDF import on one device and original rendering on the other, no live model requests');
  await checkKnowledge(a, base, db, headers, foreignHeaders);
} finally {
  await browser.close();
  await stop();
  const users = await db.user.findMany({ where: { email: { in: [email, other] } }, select: { id: true } });
  for (const { id } of users) {
    const dir = join(files, id);
    for (const name of await readdir(dir).catch(() => [])) {
      if (/^[0-9a-f-]{36}\.pdf$/.test(name)) await unlink(join(dir, name));
    }
    await rmdir(dir).catch(() => {});
  }
  await db.user.deleteMany({ where: { email: { in: [email, other] } } });
  await db.$disconnect();
}
