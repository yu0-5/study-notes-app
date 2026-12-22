// @vitest-environment node
import { expect, it } from 'vitest';
import { evaluateKnowledge } from './cases.js';
import { rank, sparseVector, type RankChunk } from './rank.js';

const chunk = (id: string, text: string, extra?: Partial<RankChunk>): RankChunk => ({
  id, text, documentId: id, heading: '', ...extra,
});

it('中文双字、兼容字形和代码标识符在词频入库前后排序一致，不改原文', () => {
  const rows = [chunk('a', '⼈机交互中的 useMemo'), chunk('b', 'useMemoized 不是同一名称')];
  const cached = rows.map(c => ({ ...c, sparse: JSON.parse(JSON.stringify(sparseVector(c.text))) }));
  const hits = rank('人机 USEMEMO', rows, 3);
  expect(rank('人机 USEMEMO', cached, 3)).toEqual(hits);
  expect(hits).toMatchObject([{ id: 'a', terms: ['人机', 'usememo'] }]);
  expect(rows[0].text).toBe('⼈机交互中的 useMemo');
});

it('同义词命中给出原文可查的别名，避免把 storage 的子串当成 RAG', () => {
  expect(rank('ＲＡＧ', [chunk('a', 'LocalStorage'), chunk('b', '检索增强生成')], 2))
    .toMatchObject([{ id: 'b', terms: ['检索增强生成'] }]);
  expect(rank('beta', [chunk('c', 'β̂ = (XᵀX)⁻¹Xᵀy')], 1)[0].terms).toContain('β');
  expect(rank('最小二乘法', [chunk('d', '最小化文件'), chunk('e', 'OLS 回归')], 2).map(h => h.id)).toEqual(['e']);
});

it('公式的运算符影响排序，忽略运算符两边的空白', () => {
  const rows = [chunk('linear', '模型 y = x + 2'), chunk('square', '模型 y = x ^ 2')];
  expect(rank('x^2', rows, 2).map(h => h.id)).toEqual(['square']);
});

it('长问句中的精确标识符可以单独召回，单个常见中文双字不产生弱命中', () => {
  const rows = [chunk('abort', 'AbortController 负责取消网络任务。'), chunk('other', '请求用户确认。')];
  expect(rank('AbortController 的请求机制有什么作用', rows, 2).map(h => h.id)).toEqual(['abort']);
});

it('保留章节命中，排除合成标题、空正文和纯标点', () => {
  const rows = [chunk('a', '统一更新订阅', { heading: '更新机制' }), chunk('b', '说明', { heading: '第 7 页' }),
    chunk('c', '  ', { heading: '更新机制' })];
  expect(rank('更新机制', rows, 2).map(h => h.id)).toEqual(['a']);
  for (const q of ['第 7 页', '，。！？', '', '___', '火山喷发']) expect(rank(q, rows, 3)).toEqual([]);
  expect(rank('更新机制', rows, 0)).toEqual([]);
});

it('同分按资料顺序，重复内容只占一个名额，优先呈现另一份资料中的证据', () => {
  const rows = [
    chunk('a', '并发更新：版本甲'), chunk('b', '并发更新：版本乙', { documentId: 'a' }),
    chunk('dup', '并发更新：版本甲 '), chunk('c', '并发更新：版本丙'),
  ];
  const hits = rank('并发更新', rows, 3);
  expect(hits.map(h => h.id)).toEqual(['a', 'c', 'b']);
  expect(hits[1].score).toBeGreaterThan(hits[2].score);
});

it('稠密向量可独立召回，无效、异维、低相似度向量不能引入结果或破坏关键词排名', () => {
  const rows = [[1, 0], [1], [0, 0], [0, 2], [NaN, 1], [1, Infinity]].map((vector, i) =>
    chunk(String(i), '选择样本 ' + i, { vector }));
  expect(rank('抽样', rows, 4)).toEqual([]);
  expect(rank('抽样', rows, 4, [2, 0])).toMatchObject([{ id: '0', terms: [] }]);
  expect(rank('样本', rows, 4, [0, 0])).toEqual(rank('样本', rows, 4));
  expect(rank('？！', rows, 4, [2, 0])).toEqual([]);
});

it('预计算词频使用自身字段，避免把原型方法误认作匹配词', () => {
  expect(rank('constructor', [chunk('a', '对象'), chunk('b', 'constructor()')], 3).map(h => h.id)).toEqual(['b']);
});

it('单字中文可按字面匹配，稀疏词元为空时仍能按向量召回', () => {
  const rows = [chunk('a', '税率规定', { vector: [1, 0] }), chunk('b', '利润分配', { vector: [0, 1] })];
  expect(rank('税', rows, 2).map(hit => hit.id)).toEqual(['a']);
  const hits = rank('ぜい', rows, 2, [1, 0]);
  expect(hits.map(hit => hit.id)).toEqual(['a']);
  expect(Number.isFinite(hits[0].score)).toBe(true);
});

it('离线检索基线使用相同资料、分段和相关性标注，跨资料问题需召回各个来源', () => {
  const result = evaluateKnowledge();
  expect(result.hybrid.recallAtK).toBeGreaterThanOrEqual(0.85);
  expect(result.hybrid.mrrAtK).toBeGreaterThanOrEqual(0.8);
  expect(result.hybrid.emptyOnNegative).toBe(1);
  for (const row of result.cases.filter(r => r.relevant.length > 1)) {
    expect(row.hybrid).toEqual(expect.arrayContaining(row.relevant));
  }
});
