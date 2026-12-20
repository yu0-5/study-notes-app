import { createHash } from 'node:crypto';
import { demoDocuments } from '../src/data/demoDocuments.js';

const health = await fetch('http://127.0.0.1:3001/api/health').then(r => r.json());
if (health.demo !== true) throw new Error('3001 端口不是 DEMO_MODE 服务，请先关闭旧后端再运行 npm run demo');
const demo = demoDocuments[0];
const requestId = crypto.randomUUID();
const response = await fetch('http://127.0.0.1:3001/api/agent/runs/stream', {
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
