// @vitest-environment node
import { expect, it } from 'vitest';
import type { AgentPayload } from '../../shared/agent.js';
import { createCorpus, runAgent } from '../agent/runtime.js';
import { citationCase, scoreCitationCase } from './citationEval.js';

it('固定 PDF 用例沿真实研读路径验证页码、读取记录、引文和关键事实，评分测试不访问网络', async () => {
  const input = citationCase();
  const corpus = createCorpus(input.documents);
  const events: AgentPayload[] = [];
  const target = corpus.chunks.find(c => c.page === 9)!;
  let round = 0;
  await runAgent(input, corpus, new AbortController().signal, async event => { events.push(event); }, async () => {
    const read = ++round === 1;
    const args = read ? { chunkId: target.chunkId } : { title: '复检要求', sections: [{
      id: 's', basis: 'source', title: '复检', markdown: '等待 **37 分钟**，设备 QZ-81。',
      citations: [{ evidenceId: target.evidenceId, quote: target.text }],
    }], limitations: [] };
    return { model: 'fixture', content: '', outputTokens: 20, toolCalls: [{
      id: 'fixture-' + round, type: 'function', function: {
        name: read ? 'read_passage' : 'submit_report', arguments: JSON.stringify(args),
      },
    }] };
  });
  const score = () => scoreCitationCase(events, corpus);
  expect(score()).toMatchObject({ passed: true, verified: 1, rounds: 2, outputTokens: 40 });
  expect(scoreCitationCase(events.slice(0, -1), corpus).passed).toBe(false);
  const event = events.find(e => e.type === 'report_ready')!;
  const section = event.payload.sections[0];
  section.markdown = '等待 12 分钟，设备 AX-04。';
  expect(score().checks.answered).toBe(false);
  section.markdown = '37分钟，QZ-81。';
  const c = section.citations[0];
  c.evidence = { ...c.evidence, page: 8 };
  expect(score().passed).toBe(false);
  c.evidence.page = 9;
  c.quote = '等待 37 分钟，QZ-81。';
  expect(score().checks.exact).toBe(false);
  c.quote = target.text;
  expect(score().passed).toBe(true);
  // 真实评估中答案正确，但模型仍附上题目已明确排除的普通样本。
  const extra = corpus.passage(corpus.chunks[0].chunkId, 0)[0];
  section.citations.push({ evidenceId: extra.evidenceId, evidence: extra, quote: extra.text });
  section.markdown += '另有普通样本，12 分钟，AX-04。';
  expect(score()).toMatchObject({ passed: false, checks: {
    answered: true, supported: true, exact: true, withinScope: false,
  } });
  section.citations.pop();
  section.markdown = '37分钟，QZ-81。';
  corpus.read.clear();
  expect(score().passed).toBe(false);
});
