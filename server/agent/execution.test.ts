// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { AGENT_LIMITS, agentPayloadSchema, agentRequestSchema, type AgentPayload } from '../../shared/agent.js';
import { studyPlan } from '../../shared/studyPlan.js';
import { citationCase } from '../scripts/citationEval.js';
import { studyCases } from '../scripts/studyCases.js';
import { planExecution } from './execution.js';
import { runAgent, createCorpus } from './runtime.js';
import { createAgentModelParser } from './modelAdapter.js';

afterEach(() => vi.unstubAllEnvs());
it('仅按目标与选定资料分配四档预算，前端不能提交自定义额度', () => {
  const sample = citationCase();
  expect(agentRequestSchema.safeParse({ ...sample, rounds: 999 }).success).toBe(false);
  const classify = (goal: string) => studyPlan({ ...sample, goal });
  expect(classify(sample.goal)).toMatchObject({ rounds: 4, calls: 8, outputTokens: 6000, totalMs: 90000, reserve: 1 });
  expect(classify('解释为什么要复检')).toMatchObject({ rounds: 8, calls: 16, reserve: 2 });
  expect(classify('逐页讲解整份资料')).toMatchObject({ rounds: 12, calls: 30, totalMs: 300000 });
  expect(studyPlan({ ...sample, documents: [...sample.documents, ...sample.documents] })).toMatchObject({ rounds: 16, calls: 40, reserve: 3 });
});

it('跨资料计划按实际读取推进，不接受缺少覆盖说明的单边对比', () => {
  const input = studyCases().find(c => c.group === 'multi')!.input;
  const corpus = createCorpus(input.documents);
  const work = planExecution(input, corpus);
  expect(work.plan.tasks).toHaveLength(3);
  corpus.passage(corpus.chunks[0].chunkId, 0);
  expect(work.reflect(1, [], false, false, false)).toMatchObject({ completed: [0], documents: 1, decision: 'read' });
  expect(work.pending()[0].documentId).toBe('d1');
  expect(() => work.checkScope(false)).toThrow('未读取');
  expect(() => work.checkScope(true)).not.toThrow();
  corpus.passage(corpus.chunks[1].chunkId, 0);
  expect(work.pending()).toEqual([]);
});

it('连续重复读取只执行一次，调整后提前收尾；监控只返回用量与工具状态', async () => {
  vi.stubEnv('MODEL_INPUT_CNY_PER_MILLION', '2'); vi.stubEnv('MODEL_OUTPUT_CNY_PER_MILLION', '4');
  const input = { ...citationCase(), goal: '解释复检' };
  const corpus = createCorpus(input.documents);
  const events: AgentPayload[] = [];
  let round = 0;
  await runAgent(input, corpus, new AbortController().signal, async e => { events.push(agentPayloadSchema.parse(e)); },
    async (_messages, _signal, _tokens, options) => {
      round++;
      expect(options?.reportOnly).toBe(round === 4);
      const args = round === 4 ? { title: '复检', limitations: [], sections: [
        { id: 's', basis: 'source', title: '要求', markdown: '37 分钟', citations: [{ ref: 'R1.1' }] },
      ] } : { chunkId: corpus.chunks[1].chunkId };
      return { model: 'fixture', inputTokens: 10, outputTokens: 20, content: '', toolCalls: [{ id: String(round), type: 'function',
        function: { name: round === 4 ? 'submit_report' : 'read_passage', arguments: JSON.stringify(args) } }] };
    });
  expect(events.flatMap(e => e.type === 'study_progress' ? e.payload.decision : [])).toEqual(['review','switch','finish','done']);
  const trace = events.find(e => e.type === 'run_metrics');
  expect(trace?.payload).toMatchObject({ failures: 2, inputTokens: 40, outputTokens: 80 });
  if (trace?.type !== 'run_metrics') throw new Error('缺少监控');
  expect(trace.payload.estimatedCny).toBeCloseTo(0.0004, 8);
  expect(JSON.stringify(trace)).not.toMatch(/复检|37 分钟|QZ-81|chunkId/);
  expect(events.at(-1)?.type).toBe('run_completed');
});

it('模型 usage 分片保留输入与输出 tokens', () => {
  const parser = createAgentModelParser();
  for (const delta of [{ choices: [{ index: 0, delta: { content: '好' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 100, completion_tokens: 1 } }, null]) {
    const frame = delta ? JSON.stringify({ model: 'fixture', ...delta }) : '[DONE]';
    parser.push(new TextEncoder().encode('data: ' + frame + '\n\n'));
  }
  expect(parser.finish()).toMatchObject({ inputTokens: 100, outputTokens: 1 });
});

it('总时限中断不服从 signal 的调用，终结一次且不虚构费用', async () => {
  const input = citationCase();
  const events: AgentPayload[] = [];
  await runAgent(input, createCorpus(input.documents), new AbortController().signal, async e => { events.push(e); },
    () => new Promise(() => {}), { ...AGENT_LIMITS, totalMs: 100, modelMs: 500 });
  expect(events.filter(e => e.type === 'run_budget_exhausted')).toHaveLength(1);
  expect(events.find(e => e.type === 'run_metrics')?.payload).toMatchObject({ inputTokens: null, outputTokens: null, estimatedCny: null });
});

it('系统研读的抽读计划跳过空页，实际读到最后一页时只勾选对应任务', () => {
  const input = { ...citationCase(), goal: '系统研读整份讲义' };
  const corpus = createCorpus(input.documents);
  const work = planExecution(input, corpus);
  expect(work.plan.kind).toBe('deep');
  expect(work.plan.tasks).toHaveLength(3);
  expect(work.plan.tasks.join('')).not.toContain('第 8 页');
  corpus.passage(corpus.chunks[1].chunkId, 0);
  expect(work.reflect(1, [], false, false, false).completed).toEqual([1]);
  expect(work.pending()).toMatchObject([{ sampleChunkId: corpus.chunks[0].chunkId }]);
});
