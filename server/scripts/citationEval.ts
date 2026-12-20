import { randomUUID } from 'node:crypto';
import { agentRequestSchema, reportSchema, type AgentPayload } from '../../shared/agent.js';
import { pageAt, versionText } from '../../shared/pdf.js';
import { hashDocument, type Corpus } from '../agent/corpus.js';

// 固定的合成资料。第一页是易混淆项，第二页留空，目标页含换行和连续空格。
export function citationCase() {
  const normalizedContent = [
    '青禾站复检规程\n普通样本封存 12 分钟后复检，使用设备 AX-04。',
    '',
    '星标样本复检规程\n青禾站的星标样本封存满  37 分钟后，\n使用设备 QZ-81 进行首次复检。',
  ].join('\f');
  const firstPage = 7;
  return agentRequestSchema.parse({
    requestId: randomUUID(), taskType: 'study_materials', primaryDocumentId: 'synthetic',
    goal: '根据讲义，青禾站的星标样本封存多少分钟后首次复检？使用哪个设备编号？请用阿拉伯数字和原编号简短回答，附原文依据。只回答星标样本。',
    documents: [{ id: 'synthetic', title: '青禾站培训讲义（合成样本）', format: 'pdf', firstPage,
      normalizedContent, contentHash: hashDocument(versionText(normalizedContent, firstPage)) }],
  });
}

export function scoreCitationCase(events: AgentPayload[], corpus: Corpus) {
  const terminal = events.at(-1);
  const summary = terminal?.type === 'run_completed' ? terminal.payload : null;
  const reports = events.flatMap(e => e.type === 'report_ready' ? [e.payload] : []);
  const report = reports.length === 1 ? reportSchema.safeParse(reports[0]).data : undefined;
  const sections = report?.sections ?? [];
  const source = sections.filter(s => s.basis === 'source');
  const all = sections.flatMap(s => s.citations);
  const doc = corpus.documents[0];
  const valid = all.filter(c => {
    const e = corpus.read.get(c.evidenceId);
    return e && e.evidenceId === c.evidence.evidenceId && e.documentId === doc.id && e.contentHash === doc.contentHash
      && e.start === c.evidence.start && e.end === c.evidence.end && e.text === c.evidence.text
      && e.documentId === c.evidence.documentId && e.contentHash === c.evidence.contentHash && e.chunkId === c.evidence.chunkId
      && e.page === c.evidence.page && e.page === pageAt(doc.normalizedContent, doc.firstPage!, e.start, e.end)
      && doc.normalizedContent.slice(e.start, e.end) === e.text && e.text.includes(c.quote);
  });
  const answer = source.map(s => s.markdown).join('\n');
  const quotes = source.flatMap(s => s.citations).filter(c => c.evidence.page === 9).map(c => c.quote).join('\n');
  const prose = sections.map(s => s.markdown).join('\n').replaceAll('*', '');
  const facts = (s: string) => /\b37\s*分钟/u.test(s.replaceAll('*', '')) && /\bQZ-81\b/u.test(s);
  const checks = {
    completed: Boolean(summary && report),
    answered: facts(answer),
    withinScope: all.every(c => c.evidence.page === 9) && !/AX-04|\b12\s*分钟/u.test(prose),
    supported: source.length > 0 && source.every(s => s.citations.some(c => c.evidence.page === 9)) && facts(quotes),
    exact: all.length > 0 && valid.length === all.length,
  };
  return {
    passed: Object.values(checks).every(Boolean), checks,
    citations: all.length, verified: valid.length, model: summary?.model ?? null,
    rounds: events.filter(e => e.type === 'model_started').length,
    calls: events.filter(e => e.type === 'tool_started').length,
    toolFailures: events.filter(e => e.type === 'tool_failed').length,
    outputTokens: summary?.outputTokens ?? null, terminal: terminal?.type ?? null,
    answer, citationsByPage: all.map(c => ({ page: c.evidence.page, quote: c.quote })),
  };
}
