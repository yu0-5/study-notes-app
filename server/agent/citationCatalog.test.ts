// @vitest-environment node
import { expect, it } from 'vitest';
import { AGENT_LIMITS, pointCount, reportSchema, type DocumentSnapshot } from '../../shared/agent.js';
import { versionText } from '../../shared/pdf.js';
import { createCorpus, hashDocument } from './corpus.js';
import { agentTools, executeTool } from './tools.js';

const source = '⼈均收⼊  和存款\n$$\n\\hat{\\sigma}^2 = \\frac{\\sum_{i=1}^n e_i^2}{n-k-1}\n$$';
function pdf(content: string): DocumentSnapshot {
  return { id: 'notes', title: '讲义', format: 'pdf', normalizedContent: content, firstPage: 3,
    contentHash: hashDocument(versionText(content, 3)) };
}
const report = (citation: unknown) => JSON.stringify({
  title: '讲解', sections: [{ id: 's', title: '公式', markdown: '核对分母。', basis: 'source', citations: [citation] }], limitations: [],
});
it('复现模型抄写 PDF 字形和空格导致的拒绝。选编号后直接还原公式和页码', () => {
  const corpus = createCorpus([pdf('上一页\f' + source)]);
  const id = corpus.chunks[1].chunkId;
  const read = executeTool(corpus, 'read_passage', JSON.stringify({ chunkId: id })).result as {quotes: Record<string,string>}[];
  const ref = Object.keys(read[0].quotes)[0];
  const submit = (citation: unknown) => executeTool(corpus, 'submit_report', report(citation)).report;
  expect(() => submit({ evidenceId: id, quote: '人均收入和存款' })).toThrow('不一致');
  expect(() => submit({ ref, quote: '伪造' })).toThrow();
  const restored = reportSchema.parse(submit({ ref }));
  expect(restored.sections[0].citations[0]).toMatchObject({ evidenceId: id, quote: source, evidence: { page: 4, text: source } });
  expect(() => submit({ ref: 'R99.9' })).toThrow('第 1 节第 1 处');
  const next = createCorpus([pdf('上一页\f' + source)]);
  next.search('存款', undefined, 1);
  expect(() => executeTool(next, 'submit_report', report({ ref }))).toThrow('未找到');
});
it('同页重复读取与章节读取编号一致；长引文按码点安全切分且保持工具预算', () => {
  const content = '甲'.repeat(299) + '😀' + '乙。'.repeat(1100);
  const corpus = createCorpus([pdf(content)]);
  const sectionId = corpus.outline('notes').items[0].sectionId;
  const result = executeTool(corpus, 'read_section', JSON.stringify({ sectionId })).result as {passages: {quotes: Record<string,string>}[]};
  expect(pointCount(JSON.stringify(result))).toBeLessThanOrEqual(AGENT_LIMITS.toolResultPoints);
  const first = result.passages[0].quotes;
  expect(Object.values(first).join('')).toBe(corpus.chunks[0].text);
  const again = executeTool(corpus, 'read_passage', JSON.stringify({ chunkId: corpus.chunks[0].chunkId })).result;
  expect(again).toMatchObject([{ quotes: first }]);
  for (const ref of corpus.citations.available()) {
    const citation = executeTool(corpus, 'submit_report', report({ ref })).report!.sections[0].citations[0];
    expect(pointCount(citation.quote)).toBeLessThanOrEqual(300);
    expect(citation.quote).not.toMatch(/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u);
    expect(citation.evidence.text).toContain(citation.quote);
  }
});
it('DeepSeek 只需选编号，不需要复写原文', () => {
  const schema = agentTools.find(tool => tool.function.name === 'submit_report')!.function.parameters;
  expect(JSON.stringify(schema)).toContain('"ref"');
  expect(JSON.stringify(schema)).not.toContain('"quote"');
});
