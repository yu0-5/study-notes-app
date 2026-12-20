import { runAgent, createCorpus } from '../server/agent/runtime.js';
import { demoAgentModel } from '../server/agent/demoModel.js';
import { demoDocuments } from '../src/data/demoDocuments.js';
import { createHash } from 'node:crypto';

const demo = demoDocuments[0];
const hash = createHash('sha256').update(demo.content).digest('hex');
const input = {
  requestId: crypto.randomUUID(), taskType: 'study_materials' as const,
  goal: '讲解会计的确认、计量和传递', primaryDocumentId: demo.id,
  documents: [{ id: demo.id, title: demo.title, format: 'markdown' as const, normalizedContent: demo.content, contentHash: hash }],
  history: [],
};
const events: string[] = [];
await runAgent(input, createCorpus(input.documents), new AbortController().signal, async d => {
  events.push(d.type);
  if (d.type === 'report_ready') console.log('REPORT_TITLE:', d.payload.title);
  if (d.type === 'run_completed') console.log('COMPLETED:', JSON.stringify(d.payload));
  if (d.type === 'run_failed' || d.type === 'run_budget_exhausted') console.log('FAILED:', JSON.stringify(d.payload));
}, demoAgentModel);
console.log('EVENTS:', events.join(' -> '));
if (!events.includes('run_completed')) process.exitCode = 1;
