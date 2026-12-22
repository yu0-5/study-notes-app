import { createCorpus, hashDocument } from '../agent/corpus.js';
import { rank } from './rank.js';

// 两种排名使用同一批合成资料和分块。相关性标注指向章节，不能靠文件名得分。
const materials = [
  ['计量经济学', {
    '参数估计': '普通最小二乘法以残差平方和最小为目标。回归系数的估计值为 β̂ = (XᵀX)⁻¹Xᵀy。',
    '相关性诊断': '方差膨胀因子可以用来诊断多重共线性。',
    '标准误': '出现异方差时，可以计算稳健标准误。',
  }],
  ['模型评估', {
    '预测误差': 'Mean squared error averages the squared prediction errors.',
    '泛化能力': '训练误差低而测试误差高，可能发生过拟合。交叉验证能帮助评估模型。',
    '回归实践': '多重共线性会令回归系数的估计不稳定，预测误差却未必明显增大。',
  }],
  ['检索系统', {
    '问答流程': '检索增强生成先从文档召回片段，再根据片段生成带有原文引用的答案。',
    '相似度': '嵌入向量可以通过余弦相似度比较，关键词则可以使用 BM25 打分。',
    '大模型': '语言生成需要检查回答是否受原始材料支持。',
  }],
  ['浏览器', {
    '缓存计算': 'React 中 useMemo 可以缓存计算结果，依赖不变时复用上次结果。',
    '取消请求': '用 AbortController 取消过期的异步请求，可避免旧结果覆盖新状态。',
    '并发控制': '提交笔记时携带版本号，通过乐观锁拒绝过期写入，保留当前草稿。',
    '会话存储': 'sessionStorage 在关闭页面后清除，localStorage 可以跨会话保留。',
  }],
  ['冲突处理', {
    '服务端校验': '数据库事务中匹配版本号，只有成功更新的请求可以递增版本。',
    '答题评分': '给定标准答案时，逐项比对提交的答案，用正确题数除以总题数。',
    '二叉树': '递归遍历时，先访问根节点，然后依次访问左、右子树。',
  }],
] as const;

const queries: [string, string[]][] = [
  ['什么是最小二乘法', ['参数估计']],
  ['OLS', ['参数估计']],
  ['ＶＩＦ 怎么诊断', ['相关性诊断']],
  ['异方差的稳健标准误', ['标准误']],
  ['MSE', ['预测误差']],
  ['过拟合和交叉验证', ['泛化能力']],
  ['RAG', ['问答流程']],
  ['余弦相似度', ['相似度']],
  ['React USEMEMO', ['缓存计算']],
  ['如何取消异步请求', ['取消请求']],
  ['AbortController', ['取消请求']],
  ['sessionStorage', ['会话存储']],
  ['递归遍历', ['二叉树']],
  ['比较两份材料中多重共线性的诊断方式与影响', ['相关性诊断', '回归实践']],
  ['版本号如何避免冲突写入', ['并发控制', '服务端校验']],
  ['OLS 和 MSE', ['参数估计', '预测误差']],
  ['火山喷发', []],
  ['浏览器', []],
  ['How to use ReactDOM', []],
  ['？！', []],
];

export function evaluateKnowledge() {
  const corpus = createCorpus(materials.map(([title, sections]) => {
    const normalizedContent = Object.entries(sections).map(([name, text]) => '# ' + name + '\n' + text).join('\n');
    return { id: title, title, normalizedContent, contentHash: hashDocument(normalizedContent), format: 'markdown' };
  }));
  const chunks = corpus.chunks.map(c => ({
    id: c.chunkId, documentId: c.documentId, text: c.text, heading: c.text.split('\n')[0].slice(2),
  }));
  const headings = new Map(chunks.map(c => [c.id, c.heading]));
  const k = 3;
  const cases = queries.map(([query, relevant]) => ({
    query, relevant,
    keyword: corpus.search(query, undefined, k).map(hit => headings.get(hit.chunkId)!),
    hybrid: rank(query, chunks, k).map(hit => headings.get(hit.id)!),
  }));
  const answerable = cases.filter(row => row.relevant.length);
  const negative = cases.filter(row => !row.relevant.length);
  function metrics(method: 'keyword' | 'hybrid') {
    let recall = 0, reciprocal = 0;
    for (const row of answerable) {
      const hits = row[method];
      recall += row.relevant.filter(label => hits.includes(label)).length / row.relevant.length;
      const first = hits.findIndex(label => row.relevant.includes(label));
      if (first >= 0) reciprocal += 1 / (first + 1);
    }
    return {
      recallAtK: recall / answerable.length, mrrAtK: reciprocal / answerable.length,
      emptyOnNegative: negative.filter(row => !row[method].length).length / negative.length,
    };
  }
  return {
    modelCalls: 0, k, documents: materials.length, chunks: chunks.length,
    answerable: answerable.length, negative: negative.length, keyword: metrics('keyword'), hybrid: metrics('hybrid'),
    limitation: '仅评估合成资料上前 3 个片段的召回与排序。负例统计空结果率，未测稠密向量、生成质量或真实用户效果。',
    cases,
  };
}
