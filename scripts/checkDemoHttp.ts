import { createHash } from 'node:crypto';
import { demoDocuments } from '../src/data/demoDocuments.js';

const port = Number(process.env.STUDY_API_PORT ?? 3001);
const base = 'http://127.0.0.1:' + port;
const health = await fetch(base + '/api/health').then(r => r.json());
if (health.demo !== true) throw new Error('请指定已开启 DEMO_MODE 的 STUDY_API_PORT');
const demo = demoDocuments[0];
const requestId = crypto.randomUUID();
const response = await fetch(base + '/api/agent/runs/stream', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ requestId, taskType: 'study_materials', goal: '讲解会计的确认、计量和传递',
    primaryDocumentId: demo.id, documents: [{ id: demo.id, title: demo.title, format: demo.format,
      normalizedContent: demo.content, contentHash: createHash('sha256').update(demo.content).digest('hex') }], history: [] }),
});
if (!response.ok || !response.body) throw new Error(`演示请求失败：HTTP ${response.status} ${await response.text()}`);
const text = await response.text();
const events = [...text.matchAll(/^event: (\S+)\ndata: (.+)$/gm)].map(match => ({ event: match[1], data: JSON.parse(match[2]) }));
const completed = events.find(e => e.event === 'run_completed');
const report = events.find(e => e.event === 'report_ready');
if (completed?.data.data.payload.model !== 'demo-offline' || !report || events.at(-1)?.event !== 'run_completed') {
  throw new Error(`演示链路异常：${text}`);
}
if (!JSON.stringify(report.data.data.payload).includes('会计是为了使信息使用者')) {
  throw new Error('演示引用没有落到讲义正文定义');
}
console.log(JSON.stringify({ health: health.status, demo: health.demo, model: completed.data.data.payload.model,
  rounds: completed.data.data.payload.rounds, calls: completed.data.data.payload.calls, title: report.data.data.payload.title,
  citations: report.data.data.payload.sections.flatMap((s: { citations: unknown[] }) => s.citations).length,
  lastEvent: events.at(-1)?.event }, null, 2));
