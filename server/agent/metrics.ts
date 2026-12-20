import type { Metrics } from '../../shared/studyPlan.js';
import type { AgentModel } from './modelAdapter.js';

function rate(key: string) {
  const raw = process.env[key]?.trim();
  return raw && Number.isFinite(Number(raw)) && Number(raw) >= 0 ? Number(raw) : null;
}

export function createTrace(traceId: string) {
  let restored = 0;
  const start = performance.now();
  const rounds: Metrics['rounds'] = [];
  const inputRate = rate('MODEL_INPUT_CNY_PER_MILLION');
  const outputRate = rate('MODEL_OUTPUT_CNY_PER_MILLION');
  const elapsed = (t: number) => Math.round(performance.now() - t);
  function track(model: AgentModel): AgentModel {
    return async (...args) => {
      const t = performance.now();
      const row: Metrics['rounds'][number] = { round: rounds.length + 1, model: null, durationMs: 0,
        status: 'error', inputTokens: null, outputTokens: null, estimatedCny: null, tools: [] };
      rounds.push(row);
      const signal = args[1];
      const abort = () => {
        row.status = signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled';
        row.durationMs = elapsed(t);
      };
      signal.addEventListener('abort', abort, { once: true });
      try {
        const reply = await model(...args);
        signal.throwIfAborted();
        row.model = reply.model.slice(0, 100);
        row.inputTokens = reply.inputTokens ?? null;
        row.outputTokens = reply.outputTokens;
        row.status = 'ok';
        if (inputRate !== null && outputRate !== null && row.inputTokens !== null && row.outputTokens !== null) {
          const cost = (row.inputTokens * inputRate + row.outputTokens * outputRate) / 1e6;
          if (Number.isFinite(cost)) row.estimatedCny = cost;
        }
        return reply;
      } finally {
        if (!signal.aborted) row.durationMs = elapsed(t);
        signal.removeEventListener('abort', abort);
      }
    };
  }
  function tool(name: string, error?: string) {
    rounds.at(-1)?.tools.push({ name, error });
  }
  function snapshot(): Metrics {
    const sum = (key: 'inputTokens' | 'outputTokens' | 'estimatedCny') =>
      rounds.length && rounds.every(r => r[key] !== null) ? rounds.reduce((n, r) => n + r[key]!, 0) : null;
    return { traceId, restored, rounds: structuredClone(rounds), durationMs: elapsed(start),
      inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), estimatedCny: sum('estimatedCny'),
      failures: rounds.reduce((n, r) => n + Number(r.status !== 'ok') + r.tools.filter(t => t.error).length, 0) };
  }
  return { track, snapshot, tool, restore: () => { restored++; } };
}
