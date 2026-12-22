export type RankChunk = {
  id: string; documentId: string; text: string; heading: string;
  sparse?: Record<string, number>; vector?: number[];
};

// 有限的同义词表仅扩展向量，不改原文、原文偏移或关键词命中。标识符按整词匹配。
const concepts: Record<string, RegExp> = {
  '@ols': /最小二乘|\b(?:ols|ordinary least squares)\b/u,
  '@vif': /方差膨胀因子|\b(?:vif|variance inflation factor)\b/u,
  '@mse': /均方误差|\b(?:mse|mean squared error)\b/u,
  '@collinearity': /多重共线性|\bmulticollinearity\b/u,
  '@heteroskedasticity': /异方差|\bheteros[ck]edasticity\b/u,
  '@beta': /β|\bbeta\b/u,
  '@ai': /人工智能|\b(?:ai|artificial intelligence)\b/u,
  '@nlp': /自然语言处理|\b(?:nlp|natural language processing)\b/u,
  '@rag': /检索增强生成|\b(?:rag|retrieval[ -]augmented generation)\b/u,
  '@llm': /大语言模型|\b(?:llms?|large language models?)\b/u,
  '@embedding': /向量表示|嵌入向量|\bembeddings?\b/u,
  '@async': /异步|\basync(?:hronous)?\b/u,
  '@recursion': /递归|\brecursi(?:ve|on)\b/u,
};
const stop = new Set('what why the how does and is of are in to a an 什么 如何 为什 么是 怎样 怎么 哪些 请问 解释 介绍 是否 有哪 说明 资料 根据 一下 举例 请用'.split(' '));
const normalize = (s: string) => s.normalize('NFKC').toLowerCase();

// 只存词频，IDF 在搜索时依据当前用户选定的资料范围计算。
export function sparseVector(text: string): Record<string, number> {
  const normalized = normalize(text);
  const counts = new Map<string, number>();
  function add(word: string) {
    if (!stop.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  let previous: { end: number; term: string } | undefined;
  for (const match of normalized.matchAll(/\p{Script=Han}+|[\p{Script=Latin}\p{Script=Greek}\p{N}_]+(?:\+\+|#)?/gu)) {
    const term = match[0];
    if (!/\p{Script=Han}/u.test(term)) {
      // 相邻操作数与运算符组成一个额外特征，避免将 x^2 与 x+2 当成相同表达式。
      if (previous) {
        const op = normalized.slice(previous.end, match.index).trim();
        if (/^[+*/^=<>≠≤≥×÷−·-]$/u.test(op)) add(previous.term + op + term);
      }
      previous = { term, end: match.index + term.length };
      if (!/^_+$/.test(term)) add(term);
      continue;
    }
    previous = undefined;
    const chars = Array.from(term);
    for (let i = 1; i < chars.length; i++) add(chars[i - 1] + chars[i]);
  }
  for (const [key, re] of Object.entries(concepts)) if (re.test(normalized)) counts.set(key, 1);
  return Object.fromEntries(counts);
}

function cosine(a: number[], b?: number[]) {
  if (!b || a.length !== b.length) return 0;
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2;
  }
  const value = dot / Math.sqrt(aa * bb);
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

const tf = (v: Record<string, number>, term: string) => Object.hasOwn(v, term) ? v[term] : 0;
// 对数词频降低重复堆词影响。多字概念相较单个中文双字片段具有更高权重。
const weight = (key: string, count: number) => key.startsWith('@') ? 2.5 : 1 + Math.log(count);
function describe(v: Record<string, number>) {
  let norm = 0, length = 0;
  for (const [key, count] of Object.entries(v)) {
    norm += weight(key, count) ** 2;
    if (!key.startsWith('@')) length += count;
  }
  return { norm: Math.sqrt(norm), length };
}

type Hit = { id: string; score: number; terms: string[] };
export function rank(query: string, chunks: RankChunk[], limit: number, queryVector?: number[]): Hit[] {
  const q = sparseVector(query);
  const keys = Object.keys(q);
  if (!Number.isSafeInteger(limit) || limit < 1) return [];
  const literal = normalize(query).trim();
  // 未分词的文字保留字面匹配，纯标点不产生语义结果。
  if (!keys.length && (!/[\p{L}\p{N}]/u.test(literal) || (stop.has(literal) && !queryVector))) return [];
  const queryNorm = describe(q).norm;
  const rows = chunks.filter(c => c.text.trim()).map(c => {
    const body = c.sparse ?? sparseVector(c.text);
    const heading = /^(全文|第 \d+ 页|未命名章节|导言)$/.test(c.heading) ? {} : sparseVector(c.heading);
    return { c, body, heading, ...describe(body) };
  });
  if (!rows.length) return [];
  const avg = rows.reduce((sum, row) => sum + row.length, 0) / rows.length || 1;
  const idf = new Map<string, number>();
  for (const key of keys) {
    if (key.startsWith('@')) continue;
    const df = rows.filter(r => tf(r.body, key) || tf(r.heading, key)).length;
    idf.set(key, Math.log(1 + (rows.length - df + 0.5) / (df + 0.5)));
  }

  const compact = normalize(query).replace(/\s+/g, '');
  const formula = idf.has(compact) && /[+*/^=<>≠≤≥×÷−·-]/u.test(compact);
  const minimum = keys.length > idf.size || idf.size > 4 ? 2 : 1;
  const candidates: { c: RankChunk; score: number; terms: string[] }[] = [];
  for (const { c, body, heading, norm, length } of rows) {
    if (formula && !tf(body, compact) && !tf(heading, compact)) continue;
    let bm25 = 0, dot = 0, matched = 0, specific = false;
    const terms = new Set<string>();
    const k = 1.2 * (0.25 + 0.75 * length / avg);
    for (const key of keys) {
      const freq = tf(body, key);
      if (freq) dot += weight(key, freq) * weight(key, q[key]);
      if (key.startsWith('@')) {
        if (freq) {
          specific = true;
          const alias = normalize(c.text).match(concepts[key]);
          if (alias) terms.add(alias[0]);
        }
        continue;
      }
      const count = freq + 0.5 * tf(heading, key);
      if (!count) continue;
      if (key.length >= 3 && /^[a-z0-9_]/.test(key)) specific = true;
      bm25 += idf.get(key)! * (2.2 * count) / (count + k);
      matched++;
      terms.add(key);
    }
    const exact = !keys.length && !stop.has(literal) && normalize(c.text).includes(literal);
    if (exact) terms.add(literal);
    const dense = queryVector ? cosine(queryVector, c.vector) : 0;
    // 长问句的单个双字重合通常是噪声。纯稠密向量命中也需要达到最低相似度。
    if (!exact && !specific && matched < minimum && dense < 0.65) continue;
    const sparse = norm && queryNorm ? dot / (norm * queryNorm) : 0;
    const coverage = matched / (idf.size || 1);
    const score = (exact ? 0.6 : 0) + 0.40 * bm25 / (1 + bm25) + 0.20 * coverage + 0.40 * sparse + 0.55 * dense;
    if (score > 0) candidates.push({ c, score, terms: [...terms].slice(0, 8) });
  }

  // 同分沿用原文顺序。对同一资料后续片段轻微降权，保留强相关的相邻证据。
  const seen = new Set<string>();
  const docs = new Set<string>();
  const hits: Hit[] = [];
  for (const { c, score, terms } of candidates.sort((a, b) => b.score - a.score)) {
    const text = c.text.trim().replace(/\s+/g, ' ');
    if (seen.has(text)) continue;
    seen.add(text);
    hits.push({ id: c.id, terms, score: score * (docs.has(c.documentId) ? 0.8 : 1) });
    docs.add(c.documentId);
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
