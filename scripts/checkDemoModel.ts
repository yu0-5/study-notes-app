import { runAgent, createCorpus } from '../server/agent/runtime.js';
import { demoAgentModel } from '../server/agent/demoModel.js';
import { createHash } from 'node:crypto';

const content = '进程是程序的一次执行过程，线程是进程内的执行单元。';
const hash = createHash('sha256').update(content).digest('hex');
const input = {
  requestId: crypto.randomUUID(), taskType: 'study_materials' as const,
  goal: '讲解进程与线程', primaryDocumentId: 'doc-1',
  documents: [{ id: 'doc-1', title: '操作系统课程笔记', format: 'text' as const, normalizedContent: content, contentHash: hash }],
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
