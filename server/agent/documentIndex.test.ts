// @vitest-environment node
import { expect, it } from 'vitest';
import { AGENT_LIMITS, agentRequestSchema, type DocumentSnapshot, type AgentPayload } from '../../shared/agent.js';
import { createCorpus, hashDocument } from './corpus.js';
import { indexDocument } from './documentIndex.js';
import { executeTool } from './tools.js';
import { retrievalCases } from './retrievalCases.js';
import { runAgent } from './runtime.js';

function doc(content: string, id = 'a', format: DocumentSnapshot['format'] = 'markdown', title = '资料') : DocumentSnapshot {
  return { id, title, format, normalizedContent: content, contentHash: hashDocument(content) };
}
it.each(retrievalCases)('固定召回评测：$name', ({ text, title, query, expected }) => {
  const corpus = createCorpus([doc(text, 'a', 'markdown', title)]);
  const hits = corpus.search(query, undefined, 1);
  if (expected === null) expect(hits).toEqual([]);
  else {
    expect(hits).toHaveLength(1);
    expect(corpus.passage(hits[0].chunkId, 0)[0].text).toContain(expected);
  }
});
it('标题层级、导言与原文范围准确，代码里的伪标题不会进入目录', () => {
  const source = '导言😀\n# 一级\n说明\n## 二级\n```md\n# 伪标题\n```\n### 三级\n正文\n# 尾章\n结尾';
  const corpus = createCorpus([doc(source)]); const outline = corpus.outline('a');
  expect(outline.items.map(s => s.title)).toEqual(['导言', '一级', '二级', '三级', '尾章']);
  expect(outline.items[2].parentId).toBe(outline.items[1].sectionId);
  expect(outline.items[3].parentId).toBe(outline.items[2].sectionId);
  expect(outline.items[4].parentId).toBeNull();
  const index = indexDocument(doc(source));
  expect(index.ranges.map(r => source.slice(r.start, r.end)).join('')).toBe(source);
  expect(corpus.read.size).toBe(0);
  for (const chunk of corpus.chunks) {
    expect(source.slice(chunk.start, chunk.end)).toBe(chunk.text);
    expect(chunk.lineStart).toBe(1 + source.slice(0, chunk.start).split('\n').length - 1);
  }
});
it.each(['```', '~~~~'])('完整短代码块保留在同一片段，围栏 %s', fence => {
  const code = `${fence}ts\nconst label = '😀';\n${fence}\n`;
  const corpus = createCorpus([doc('# 示例\n正文\n' + code + '尾注')]);
  const result = corpus.section(corpus.outline('a').items[0].sectionId);
  expect(result.passages.find(p => p.code)).toMatchObject({ text: code, partialCode: false });
});
it('超长或未闭合代码有不完整标记，码点边界与正文预算仍受限', () => {
  for (const source of ['# 示例\n```ts\n' + '😀值\n'.repeat(1200) + '```\n', '# 示例\n~~~\n# 仍在代码里\n']) {
    const corpus = createCorpus([doc(source)]); const sectionId = corpus.outline('a').items[0].sectionId;
    let cursor: number | null = 0; const seen: string[] = [];
    while (cursor !== null) {
      const result = corpus.section(sectionId, cursor);
      expect(Array.from(JSON.stringify(result)).length).toBeLessThanOrEqual(AGENT_LIMITS.toolResultPoints);
      result.passages.forEach(p => { if (p.code) expect(p.partialCode).toBe(true); seen.push(p.text); });
      cursor = result.nextCursor;
    }
    expect(seen.join('')).toBe(source);
    expect(corpus.chunks.every(c => Array.from(c.text).length <= 1200)).toBe(true);
  }
});
it('TXT 的井号与围栏保持正文；无标题资料也能按全文章节读取', () => {
  const source = '# 普通文本\n```\n# 文本标题\n```';
  const corpus = createCorpus([doc(source, 'a', 'text')]);
  expect(corpus.outline('a').items.map(s => s.title)).toEqual(['全文']);
  expect(corpus.section(corpus.outline('a').items[0].sectionId).passages.map(p => p.text).join('')).toBe(source);
});
it('长目录分页无遗漏、大小有界，长标题不突破预算', () => {
  const source = Array.from({length: 50}, (_, i) => `## ${i} ${'标题'.repeat(100)}\n正文\n`).join('');
  const corpus = createCorpus([doc(source)]); const ids: string[] = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const result = corpus.outline('a', cursor);
    expect(Array.from(JSON.stringify(result)).length).toBeLessThanOrEqual(4000);
    ids.push(...result.items.map(s => s.sectionId)); cursor = result.nextCursor;
  }
  expect(ids).toHaveLength(50); expect(new Set(ids).size).toBe(50);
});
it('章节只读自身正文，不自动越过子章节；只有返回的正文登记为已读', () => {
  const corpus = createCorpus([doc('# 一级\n父级正文\n## 二级\n' + '子级正文😀'.repeat(1700))]);
  const sections = corpus.outline('a').items;
  expect(corpus.section(sections[0].sectionId).passages.map(p => p.text).join('')).toBe('# 一级\n父级正文\n');
  const result = corpus.section(sections[1].sectionId);
  expect(result.nextCursor).not.toBeNull();
  expect(corpus.read.size).toBe(1 + result.passages.length);
  expect(corpus.read.size).toBeLessThan(corpus.chunks.length);
});
it('章节 ID 绑定资料身份和版本，拒绝越界、未知及失效游标', () => {
  const corpus = createCorpus([doc('# 重复\n内容'), doc('# 重复\n内容', 'b')]);
  const id = corpus.outline('a').items[0].sectionId;
  expect(id).not.toBe(corpus.outline('b').items[0].sectionId);
  expect(() => corpus.outline('outside')).toThrow('本次');
  expect(() => corpus.outline('a', 999)).toThrow('位置');
  expect(() => corpus.section(id, 999)).toThrow('位置');
  expect(() => createCorpus([doc('# 新版\n内容')]).section(id)).toThrow('版本');
  expect(() => executeTool(corpus, 'read_section', JSON.stringify({sectionId: id, cursor: -1}))).toThrow();
});
it('同分结果按原文顺序，英文标识符不被文档标题掩盖', () => {
  const source = Array.from({length: 15}, (_, i) => `# 章节${i}\n相同命中值。\n`).join('');
  const corpus = createCorpus([doc(source)]);
  expect(corpus.search('命中', undefined, 5).map(h => h.start)).toEqual(corpus.chunks.slice(0, 5).map(c => c.start));
  const two = createCorpus([doc('不相关内容', 'a', 'text', 'useMemo'), doc('useMemo 计算缓存', 'b')]);
  expect(two.search('useMemo', undefined, 5).map(h => h.documentId)).toEqual(['b']);
});
it('目录不可当引用，章节正文可以提交报告且保留规范 evidence 契约', () => {
  const corpus = createCorpus([doc('# 章节\n真实依据')]);
  const outline = executeTool(corpus, 'get_document_outline', '{"documentId":"a"}').result as ReturnType<typeof corpus.outline>;
  const report = (id: string) => JSON.stringify({ title: '讲解', sections: [{id:'s',title:'知识',markdown:'解释',basis:'source',citations:[{evidenceId:id,quote:'真实依据'}]}],limitations:[] });
  expect(() => executeTool(corpus, 'submit_report', report(outline.items[0].sectionId))).toThrow('已读取');
  const read = executeTool(corpus, 'read_section', JSON.stringify({sectionId:outline.items[0].sectionId})).result as ReturnType<typeof corpus.section>;
  expect(executeTool(corpus, 'submit_report', report(read.passages[0].evidenceId)).report?.sections[0].citations[0].evidence.text).toContain('真实依据');
});
it('长资料总体导学走目录、章节读取、报告提交闭环，保留收尾预算', async () => {
  const documents = [doc('# 概念\n' + '状态提升到公共父组件。'.repeat(1500) + '\n# 实践\n通过 props 和回调进行通信。')];
  const input = agentRequestSchema.parse({requestId:'550e8400-e29b-41d4-a716-446655440000', taskType:'study_materials',goal:'整体导学',primaryDocumentId:'a',documents});
  const events: AgentPayload[] = []; let round = 0;
  await runAgent(input, createCorpus(documents), new AbortController().signal, async e => { events.push(e); }, async messages => {
    round++; const previous = JSON.parse(messages.findLast(m => m.role === 'tool')?.content ?? '{}');
    const name = round === 1 ? 'get_document_outline' : round === 2 ? 'read_section' : 'submit_report';
    const args = round === 1 ? {documentId:'a'} : round === 2 ? {sectionId:previous.items[1].sectionId}
      : {title:'整体导学',sections:[{id:'s',title:'实践',markdown:'通过属性和回调协调。',basis:'source',citations:[{evidenceId:previous.passages[0].evidenceId,quote:'通过 props 和回调进行通信。'}]}],limitations:['概念章节尚未展开']};
    return {model:'fixture', content:'', outputTokens:20, toolCalls:[{id:`call-${round}`,type:'function',function:{name,arguments:JSON.stringify(args)}}]};
  });
  expect(events.at(-1)).toMatchObject({type:'run_completed',payload:{rounds:3,calls:3}});
  expect(events.find(e => e.type === 'report_ready')).toBeDefined();
});
