import type { AgentEvent, AgentPayload, AgentRunRequest, StudyReport } from '../../shared/agent';
export const fixtureReport: StudyReport = { title: '核心原理', sections: [{ id: 's1', title: '知识讲解',
  markdown: '这是针对文件的讲解，先理解再整理。', basis: 'supplement', citations: [] }], limitations: [] };
export function finishAgent(input: AgentRunRequest, onEvent: (event: AgentEvent) => void, report = fixtureReport) {
  const runId = crypto.randomUUID(); let seq = 0;
  const send = (data: AgentPayload) => onEvent({ protocolVersion: 1, requestId: input.requestId, runId, seq: ++seq, timestamp: new Date().toISOString(), data });
  send({ type: 'run_started', payload: { primaryDocumentId: input.primaryDocumentId } });
  send({ type: 'report_ready', payload: report });
  send({ type: 'run_completed', payload: { model: 'test-model', rounds: 1, calls: 1, outputTokens: 12 } });
  return report;
}
