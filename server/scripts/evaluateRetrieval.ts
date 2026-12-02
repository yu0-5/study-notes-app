import { createCorpus, hashDocument } from '../agent/corpus.js';
import { retrievalCases } from '../agent/retrievalCases.js';

const results = retrievalCases.map(c => {
  const corpus = createCorpus([{id:'a', title:c.title, format:'markdown', normalizedContent:c.text, contentHash:hashDocument(c.text)}]);
  const hits = corpus.search(c.query, undefined, 1);
  const actual = hits[0] ? corpus.passage(hits[0].chunkId, 0)[0].text : null;
  return { name:c.name, query:c.query, expected:c.expected, passed:c.expected === null ? !hits.length : Boolean(actual?.includes(c.expected)),
    retrievedLine: hits[0]?.lineStart ?? null };
});
console.log(JSON.stringify({kind:'deterministic-retrieval', modelCalls:0, total:results.length,
  passed:results.filter(c => c.passed).length, limitation:'仅验证固定资料的定位，不衡量真实模型完成率、语义正确率或相对旧版的性能提升。', results}, null, 2));
if (results.some(c => !c.passed)) process.exitCode = 1;
