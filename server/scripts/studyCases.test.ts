// @vitest-environment node
import { expect, it } from 'vitest';
import { agentPayloadSchema, type AgentPayload } from '../../shared/agent.js';
import { createCorpus, runAgent } from '../agent/runtime.js';
import { gradeStudy, studyCases } from './studyCases.js';

const cases = studyCases();
it('评估集包含 21 个不同用例', () => {
  expect(new Set(cases.map(c => c.id)).size).toBe(21);
  expect(['concept','pdf','multi','missing','scope','long'].map(g => cases.filter(c => c.group === g).length)).toEqual([4,5,3,3,3,3]);
});

// Oracle fixtures verify tool execution and the scoring code, not model quality.
it.each(cases)('离线回放 $id 并确认评分器拒绝无效终态', async sample => {
  const corpus = createCorpus(sample.input.documents);
  const events: AgentPayload[] = [];
  const targets = sample.id === 'pdf-citation-v1' ? [{ doc: 0, fact: 'QZ-81' }] : sample.targets;
  const calls = targets.length ? targets.map(t => corpus.chunks.find(c =>
    c.documentId === sample.input.documents[t.doc].id && c.text.includes(t.fact))!) : [corpus.chunks[0]];
  let step = 0;
  await runAgent(sample.input, corpus, new AbortController().signal, async e => { events.push(agentPayloadSchema.parse(e)); }, async () => {
    const call = (name: string, args: unknown, id: string) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
    const report = {
      title: '讲义', limitations: targets.length ? [] : ['资料未提供这一信息'],
      sections: targets.length ? targets.map((target, i) => ({ id: String(i), title: '原文', basis: 'source',
        markdown: sample.id === 'pdf-citation-v1' ? '37 分钟 QZ-81' : target.fact, citations: [{ ref: 'R' + (i + 1) + '.1' }] }))
        : [{ id: 'none', title: '范围', basis: 'supplement', markdown: '资料未提供', citations: [] }],
    };
    return { model: 'fixture', content: '', inputTokens: 20, outputTokens: 50, toolCalls: step++ === 0
      ? sample.id === 'ols-blocks'
        ? ['get_formula','get_table'].map(name => call(name, {documentId:'d0', page:5}, name))
        : calls.map((c, i) => call('read_passage', { chunkId: c.chunkId }, 'read' + i))
      : [call('submit_report', report, 'finish')] };
  });
  const grade = gradeStudy(sample, events, corpus);
  expect(grade.passed, JSON.stringify(grade.checks)).toBe(true);
  expect(gradeStudy(sample, events.slice(0, -1), corpus).passed).toBe(false);
  const report = events.find(e => e.type === 'report_ready');
  if (report?.type !== 'report_ready') throw new Error('缺少报告');
  report.payload.sections[0].markdown = sample.exclude[0] ?? '无依据';
  report.payload.limitations = [];
  expect(gradeStudy(sample, events, corpus).passed).toBe(false);
});
