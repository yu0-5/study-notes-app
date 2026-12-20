import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { AGENT_LIMITS, type AgentPayload } from '../../shared/agent.js';
import { createCorpus, runAgent } from '../agent/runtime.js';
import { callAgentModel } from '../agent/modelAdapter.js';
import { citationCase, scoreCitationCase } from './citationEval.js';

async function main() {
  const args = process.argv.slice(2);
  const input = citationCase();
  const corpus = createCorpus(input.documents);
  if (args.length !== 1 || args[0] !== '--live') {
    if (args.length && (args.length !== 1 || args[0] !== '--dry-run')) throw new Error('仅支持 --dry-run 或 --live');
    console.log(JSON.stringify({ mode: 'dry-run', modelCalls: 0, goal: input.goal,
      source: input.documents[0].normalizedContent, maxRounds: AGENT_LIMITS.rounds,
      note: '仅预览。真实评估会消耗 API 额度，使用 npm run eval:live -- --live 执行一次。' }, null, 2));
    return;
  }
  const path = new URL('../../.env', import.meta.url);
  if (existsSync(path)) loadEnvFile(path);
  if (process.env.DEMO_MODE === '1') throw new Error('请退出 DEMO_MODE 再执行真实评估');
  if (!process.env.MODEL_API_KEY?.trim()) throw new Error('未设置 MODEL_API_KEY，真实评估未执行');
  const started = performance.now();
  const events: AgentPayload[] = [];
  let failure: string | undefined;
  try {
    await runAgent(input, corpus, AbortSignal.timeout(AGENT_LIMITS.totalMs),
      async event => { events.push(event); }, callAgentModel);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    failure = /^(DeepSeek|模型API|模型配置)/.test(message) ? message : '模型调用或研读流程异常，请检查连接及模型响应';
  }
  const result = scoreCitationCase(events, corpus);
  console.log(JSON.stringify({ mode: 'live', caseId: 'pdf-citation-v1', elapsedMs: Math.round(performance.now() - started),
    ...result, failure, passed: !failure && result.passed }, null, 2));
  if (failure || !result.passed) process.exitCode = 1;
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : '评估启动失败');
  process.exitCode = 1;
});
