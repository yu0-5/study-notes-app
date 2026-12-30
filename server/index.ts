import { PrismaClient } from '@prisma/client';
import { accounts } from './middleware/accounts.js';
import { createHistory } from './repositories/history.js';
import { workspaceRouter } from './routes/workspace.js';
import { knowledgeRouter } from './routes/knowledge.js';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import express from 'express';
import { createStudyChatRouter } from './routes/studyChat.js';
import { streamOrganizeNotes } from './services/organizeNotes.js';
import { jsonBodyParser } from './middleware/jsonBody.js';
import { createCardRouter } from './routes/cards.js';
import { createQuizRouter } from './routes/quizzes.js';
import { createAgentRouter } from './routes/agentRuns.js';
import { createLessonRouter } from './routes/lessons.js';
import { createStudyModels } from './models/registry.js';
import { createPdfVisionRouter } from './routes/pdfVision.js';

const envPath = new URL('../.env', import.meta.url);
if (existsSync(envPath)) loadEnvFile(envPath);

const demoMode = process.env.DEMO_MODE === '1';
const { agent, lesson, voice, vision } = await createStudyModels(process.env);
const app = express();
const PORT = Number(process.env.STUDY_API_PORT ?? 3001);
const db = process.env.DATABASE_URL && process.env.STUDY_GUEST !== '1' ? new PrismaClient() : undefined;
if (!db && !demoMode && process.env.NODE_ENV === 'production') {
  throw new Error('生产服务需要配置 DATABASE_URL 并启用账号模式');
}
const account = db && accounts(db);
const history = db && createHistory(db);

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok', service: 'study-notes-api', demo: demoMode, vision: Boolean(vision),
    voice: voice.mode, realtimeLesson: true, streamingAsr: Boolean(voice.stream), streamingTts: Boolean(voice.synthesizeStream) });
});

if (account && db && history) {
  await db.$connect();
  app.use(account.router);
  app.use(workspaceRouter(db));
  app.use(history.router);
} else app.get('/api/account/session', (_req, res) => { res.json({ enabled: false, demo: demoMode }); });
app.use(createPdfVisionRouter(vision));
app.use(jsonBodyParser);

let modelBusy = false;
const acquireModelTask = () => {
  if (modelBusy) return null;
  modelBusy = true;
  return () => { modelBusy = false; };
};

if (db) app.use(knowledgeRouter(db, acquireModelTask));
app.use(createStudyChatRouter({ stream: streamOrganizeNotes, acquire: acquireModelTask }));
app.use(createAgentRouter({ acquire: acquireModelTask, model: agent, history }));
const lessons = createLessonRouter({
  acquire: acquireModelTask,
  model: lesson,
  history,
  authorize: account && history ? async (req, id) => {
    const user = await account.identify(req);
    return user && await history.ownsLesson(user.id, id) ? user.id : false;
  } : undefined,
  voice,
});
app.use(lessons);
app.use(createCardRouter({ acquire: acquireModelTask }));
app.use(createQuizRouter({ acquire: acquireModelTask }));

if (process.env.STUDY_SERVE_WEB === '1') app.use(express.static('dist'));
const onError: express.ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status === 413 ? 413 : err.status === 400 ? 400 : 500;
  res.status(status).json({ message: status === 413 ? '请求过大，请减少资料后重试' : status === 400 ? '请求格式无效' : '服务暂时不可用，请稍后重试' });
};
app.use(onError);
const server = app.listen(PORT, '127.0.0.1', () => {
  const address = server.address();
  console.log(`后端已启动：http://127.0.0.1:${address && typeof address === 'object' ? address.port : PORT}`);
  if (db) console.log('账号与 PostgreSQL 持久化已启用');
  if (demoMode) console.log('离线演示：Agent 研读与互动课堂使用内置模型和课堂音频；其它 AI 功能仍需密钥。');
});
lessons.attachSpeech(server);
server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE'
    ? `后端启动失败：端口 ${PORT} 已被占用，请先关闭旧服务。`
    : `后端启动失败：${error.message}`);
  process.exit(1);
});
