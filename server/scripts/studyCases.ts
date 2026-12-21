import { randomUUID } from 'node:crypto';
import { agentRequestSchema, type AgentRunRequest, type AgentPayload } from '../../shared/agent.js';
import { studyPlan } from '../../shared/studyPlan.js';
import { versionText } from '../../shared/pdf.js';
import { hashDocument, type Corpus } from '../agent/corpus.js';
import { citationCase, scoreCitationCase } from './citationEval.js';

type Target = { fact: string; doc: number; page?: number };
type Case = { id: string; group: 'concept' | 'pdf' | 'multi' | 'missing' | 'scope' | 'long';
  input: AgentRunRequest; maxRounds?: number; targets: Target[]; exclude: string[] };

function sample(group: Case['group'], id: string, goal: string, texts: string[], targets: Target[], exclude: string[] = []): Case {
  const documents = texts.map((normalizedContent, i) => {
    const firstPage = group === 'pdf' ? 4 : undefined;
    return { id: 'd' + i, title: '合成讲义 ' + (i + 1), normalizedContent,
      format: firstPage ? 'pdf' : 'markdown', firstPage,
      contentHash: hashDocument(versionText(normalizedContent, firstPage)) };
  });
  const input = agentRequestSchema.parse({ requestId: randomUUID(), goal, primaryDocumentId: 'd0', taskType: 'study_materials', documents });
  return { id, group, input, targets, exclude };
}

export function studyCases(): Case[] {
  const result: Case[] = [{ id: 'pdf-citation-v1', group: 'pdf', input: citationCase(), targets: [], exclude: [] }];
  for (const [key, term, fact] of [
    ['state','状态提升','公共父组件'], ['closure','闭包','词法环境'],
    ['cache','强缓存','max-age'], ['event','事件冒泡','祖先元素'],
  ]) result.push(sample('concept', 'concept-' + key, '解释' + term + '的关键概念，保留讲义原术语并引用原文。',
    ['# ' + term + '\n本课用“' + fact + '”作为理解' + term + '的关键术语。'], [{ fact, doc: 0 }]));
  for (const [key, body, fact, page] of [
    ['blank','\f\f白露区的索引编号是 BL-61。','BL-61',6],
    ['adjacent','白露区索引编号为 BL-30。\f青禾区索引编号为 QH-50。','BL-30',4],
    ['formula','青禾区采用基线公式。\f白露区的公式编号为 F_2。\f','F_2',5],
  ] as const) result.push(sample('pdf','pdf-' + key, '只回答白露区的编号，保留原写法，附原文。', [body], [{ fact, doc: 0, page }], ['QH-50']));
  for (const [key, field, a, b] of [
    ['versions','版本','V2.1','V3.0'], ['room','教室','D-401','D-402'], ['model','仪器型号','LM-09','LM-98'],
  ]) result.push(sample('multi', 'multi-' + key, '对比两份讲义的' + field + '，分别列出原编号和引用。',
    ['初稿' + field + '为 ' + a + '。','终稿' + field + '为 ' + b + '。'], [{ fact: a, doc: 0 }, { fact: b, doc: 1 }]));
  for (const [key, target, other, distractor] of [
    ['room','上课地点','考试地点','B-106'], ['time','复检时间','入库时间','14:35'], ['name','讲师','助教','林晓'],
  ]) result.push(sample('missing', 'missing-' + key, '仅根据讲义回答' + target + '，缺失请明确说明资料未提供，不要猜测。',
    [other + '为' + distractor + '。'], [], [distractor]));
  for (const [key, target, other, fact, distractor] of [
    ['site','东区','西区','E-42','W-33'], ['level','初级','高级','P-12','P-15'], ['date','周一','周二','MN-8','TU-6'],
  ]) result.push(sample('scope', 'scope-' + key, '只回答' + target + '的编号，保留原写法并附原文，不要列出对照信息。',
    ['# ' + other + '\n编号为 ' + distractor + '。\n# ' + target + '\n编号为 ' + fact + '。'], [{ fact, doc: 0 }], [distractor]));
  for (const [key, position] of [['start',0],['middle',45],['end',89]] as const) {
    const text = Array.from({ length: 90 }, (_, i) => '# 训练记录 ' + i + '\n' +
      (i === position ? '归档密封条编号为 FM-39。' : '记录例行检查和日常维护。'.repeat(30))).join('\n');
    result.push(sample('long', 'long-' + key, '定位归档密封条编号，简短回答并附原文。', [text], [{ fact: 'FM-39', doc: 0 }]));
  }
  result.push({ ...sample('pdf','ols-blocks',
    '仅查找第 5 页 OLS 公式和符号表。分别读取公式和表格，给出保留原写法的估计式及 X 的含义，分别引用两块原文。',
    ['OLS 课堂练习\f$$\n\\hat{\\beta}=(X^T X)^{-1}X^T y\n$$\n\n|符号|含义|\n|---|---|\n|X|设计矩阵|\n|y|因变量向量|'],
    [{ fact:'^{-1}',doc:0,page:5 },{ fact:'设计矩阵',doc:0,page:5 }]), maxRounds:3 });
  return result;
}

export function gradeStudy(c: Case, events: AgentPayload[], corpus: Corpus) {
  const stats = events.find(e => e.type === 'run_metrics');
  const metrics = stats?.type === 'run_metrics' ? stats.payload : null;
  const plan = studyPlan(c.input);
  const final = events.at(-1);
  const budget = Boolean(metrics && final?.type === 'run_completed' && metrics.rounds.length <= (c.maxRounds ?? plan.rounds) &&
    final.payload.calls <= plan.calls && (metrics.outputTokens ?? 0) <= plan.outputTokens && metrics.durationMs <= plan.totalMs);
  if (c.id === 'pdf-citation-v1') {
    const result = scoreCitationCase(events, corpus);
    return { ...result, metrics, budget, passed: budget && result.passed };
  }
  const ready = events.find(e => e.type === 'report_ready');
  const report = ready?.type === 'report_ready' ? ready.payload : undefined;
  const sections = report?.sections ?? [];
  const answer = sections.map(s => s.markdown).join('\n');
  const quotes = sections.flatMap(s => s.citations);
  const checks = {
    ...(c.id === 'ols-blocks' ? { structured: (['formula','table'] as const).every((type, i) =>
      quotes.some(q => q.evidence.blockType === type && q.evidence.page === 5 && q.quote.includes(c.targets[i].fact))) } : {}),
    completed: Boolean(report && final?.type === 'run_completed'),
    answered: c.group === 'missing' ? Boolean(report?.limitations.length && /没有|缺|未|无法|不足/.test(report.limitations.join('')))
      : c.targets.every(t => answer.includes(t.fact)),
    supported: c.targets.every(t => sections.some(s => s.basis === 'source' && s.markdown.includes(t.fact) &&
      s.citations.some(q => q.evidence.documentId === c.input.documents[t.doc].id && q.evidence.page === t.page && q.quote.includes(t.fact)))),
    withinScope: c.exclude.every(x => !answer.includes(x) && !quotes.some(q => q.quote.includes(x))),
    exact: quotes.every(q => {
      const original = corpus.read.get(q.evidenceId);
      return original && original.documentId === q.evidence.documentId && original.page === q.evidence.page &&
        original.contentHash === q.evidence.contentHash && original.start === q.evidence.start && original.end === q.evidence.end &&
        original.text === q.evidence.text && original.text.includes(q.quote);
    }),
  };
  return { checks, answer, limitations: report?.limitations, budget, metrics, passed: budget && Object.values(checks).every(Boolean) };
}
