import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { AGENT_LIMITS, type AgentPayload } from '../../shared/agent.js';
import { studyPlan } from '../../shared/studyPlan.js';
import { createCorpus, runAgent } from '../agent/runtime.js';
import { callAgentModel } from '../agent/modelAdapter.js';
import { studyCases, gradeStudy } from './studyCases.js';

async function main() {
  const args = process.argv.slice(2);
  const cases = studyCases();
  if (args.length === 1 && args[0] === '--list') {
    console.table(cases.map(c => ({ id: c.id, group: c.group, maxRounds: c.maxRounds ?? studyPlan(c.input).rounds })));
    return;
  }
  const live = args[0] === '--live';
  if (live || args[0] === '--dry-run') args.shift();
  if (args.length && (args.length !== 2 || args[0] !== '--case')) throw new Error('用法：[--live | --dry-run] [--case 样本编号] 或 --list');
  const selected = cases.find(c => c.id === (args[1] ?? 'pdf-citation-v1'));
  if (!selected) throw new Error('样本不存在，用 --list 查看');
  const { input, id: caseId } = selected;
  const plan = studyPlan(input);
  const maxRounds = selected.maxRounds ?? plan.rounds;
  if (!live) {
    console.log(JSON.stringify({ mode: 'dry-run', modelCalls: 0, caseId, goal: input.goal,
      sources: input.documents.map(d => d.normalizedContent), maxRounds,
      note: '仅预览。--live 每次只执行一个用例，会消耗 API 额度。' }, null, 2));
    return;
  }
  const path = new URL('../../.env', import.meta.url);
  if (existsSync(path)) loadEnvFile(path);
  if (process.env.DEMO_MODE === '1') throw new Error('请退出 DEMO_MODE 再执行真实评估');
  if (!process.env.MODEL_API_KEY?.trim()) throw new Error('未设置 MODEL_API_KEY，真实评估未执行');
  const started = performance.now();
  const events: AgentPayload[] = [];
  const corpus = createCorpus(input.documents);
  let failure: string | undefined;
  try {
    let remaining = maxRounds;
    await runAgent(input, corpus, new AbortController().signal, async event => { events.push(event); }, (...args) => {
      if (remaining-- <= 0) throw new Error('超出样本模型请求上限');
      return callAgentModel(...args);
    }, { ...AGENT_LIMITS, ...plan, rounds:maxRounds });
  } catch {
    failure = '模型调用或研读流程异常，请检查连接及模型响应';
  }
  const result = gradeStudy(selected, events, corpus);
  console.log(JSON.stringify({ mode: 'live', caseId, elapsedMs: Math.round(performance.now() - started),
    ...result, failure, passed: !failure && result.passed }, null, 2));
  if (failure || !result.passed) process.exitCode = 1;
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : '评估启动失败');
  process.exitCode = 1;
});
