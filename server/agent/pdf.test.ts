// @vitest-environment node
import { expect, it } from 'vitest';
import { createAgentInput, scopePdf, agentScopeError } from '../../src/utils/agentInput.js';
import { agentRequestSchema } from '../../shared/agent.js';
import { pageAt } from '../../shared/pdf.js';
import { createCorpus } from './corpus.js';
import { executeTool } from './tools.js';

const pdf = { id: 'pdf', title: '网络', projectId: 'course', format: 'pdf' as const,
  content: '不要发送这一页\f第一段😀\f\f拥塞控制\n' + '长文'.repeat(800) + '\f不在范围内' };

it('按物理页选取正文，保留空页、长页和非 BMP 字符的真实引用位置', async () => {
  const scoped = scopePdf(pdf, { from: 2, to: 4 });
  const input = await createAgentInput(pdf.id, [scoped], '讲解', []);
  const [doc] = input.documents;
  expect(doc.normalizedContent).not.toMatch(/不要发送|不在范围/);
  const corpus = createCorpus([doc]);
  expect(corpus.outline(pdf.id).items.map(s => s.title)).toEqual(['第 2 页', '第 3 页', '第 4 页']);
  expect([...new Set(corpus.chunks.map(c => c.page))]).toEqual([2, 4]);
  expect(corpus.chunks.filter(c => c.page === 4).length).toBeGreaterThan(1);
  expect(corpus.chunks.map(c => c.text).join('')).toBe(doc.normalizedContent.replaceAll('\f', ''));
  for (const c of corpus.chunks) {
    expect(doc.normalizedContent.slice(c.start, c.end)).toBe(c.text);
    expect(pageAt(doc.normalizedContent, 2, c.start, c.end)).toBe(c.page);
  }
  const hit = corpus.search('拥塞控制', undefined, 1)[0];
  const evidence = corpus.passage(hit.chunkId, 0)[0];
  const report = executeTool(corpus, 'submit_report', JSON.stringify({ title: '复习', sections: [{
    id: 's', title: '网络', markdown: '拥塞控制', basis: 'source',
    citations: [{ evidenceId: evidence.evidenceId, quote: '拥塞控制' }],
  }], limitations: [] })).report;
  expect(report?.sections[0].citations[0].evidence.page).toBe(4);
  expect(() => createCorpus([{ ...doc, firstPage: 1 }])).toThrow('版本');
  expect(() => pageAt(doc.normalizedContent, 2, 0, doc.normalizedContent.length)).toThrow('单页');
  expect(agentRequestSchema.safeParse({ ...input, documents: [{ ...doc, firstPage: 300 }] }).success).toBe(false);
});

it('只读扫描页、错误页码与超限范围均有明确提示，缩小范围后可继续', () => {
  expect(agentScopeError([scopePdf(pdf, { from: 3, to: 3 })])).toContain('没有可提取文字');
  expect(agentScopeError([scopePdf(pdf, { from: 3, to: 2 })])).toContain('有效');
  const long = { ...pdf, content: '词'.repeat(50000) + '\f摘要' };
  expect(agentScopeError([scopePdf(long)])).toContain('缩小');
  expect(agentScopeError([scopePdf(long, { from: 2, to: 2 })])).toBe('');
});
