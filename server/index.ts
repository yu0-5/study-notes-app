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
app.use(createPdfVisionRouter(vision));
app.use(jsonBodyParser);

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok', service: 'study-notes-api', demo: demoMode, vision: Boolean(vision), voice: voice.mode, streamingAsr: Boolean(voice.stream) });
});

let modelBusy = false;
const acquireModelTask = () => {
  if (modelBusy) return null;
  modelBusy = true;
  return () => { modelBusy = false; };
};

app.use(createStudyChatRouter({ stream: streamOrganizeNotes, acquire: acquireModelTask }));
app.use(createAgentRouter({ acquire: acquireModelTask, model: agent }));
const lessons = createLessonRouter({
  acquire: acquireModelTask,
  model: lesson,
  voice,
});
app.use(lessons);
app.use(createCardRouter({ acquire: acquireModelTask }));
app.use(createQuizRouter({ acquire: acquireModelTask }));

const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`后端已启动：http://127.0.0.1:${PORT}`);
  if (demoMode) console.log('离线演示：Agent 研读与互动课堂使用内置模型和课堂音频；其它 AI 功能仍需密钥。');
});
lessons.attachSpeech(server);
server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE'
    ? `后端启动失败：端口 ${PORT} 已被占用，请先关闭旧服务。`
    : `后端启动失败：${error.message}`);
  process.exit(1);
});
