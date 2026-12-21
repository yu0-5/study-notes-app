// @vitest-environment node
import { expect, it } from 'vitest';
import { evidenceSchema, snapshotSchema, type DocumentSnapshot } from '../../shared/agent.js';
import { pageBlocks } from '../../shared/blocks.js';
import { boardItem } from '../../shared/lesson.js';
import { versionText } from '../../shared/pdf.js';
import { verifyEvidence } from '../../src/utils/verifyEvidence.js';
import { createAgentInput, scopePdf } from '../../src/utils/agentInput.js';
import { createCorpus, hashDocument } from './corpus.js';
import { executeTool, resolveCitation } from './tools.js';
import { preservedPassages } from './execution.js';

const latex = '$$\n\\hat\\beta_1=\\frac{x_i^2}{y_i}\n$$';
const table = '|量|值|\n|---|---|\n|X|3|';
const page = ['  文字层📝', latex, '【批注】检查分母', table].join('\n\n');
function snapshot(content = '\f' + page): DocumentSnapshot {
  return { normalizedContent:content, id:'a', format:'pdf', title:'OLS', firstPage:5,
    contentHash:hashDocument(versionText(content, 5)) };
}

it('空白物理页计入页码，文字层、上下标分式、批注与表格的 UTF-16 原文可逆', () => {
  const corpus = createCorpus([snapshot()]);
  expect(corpus.list()[0]).toMatchObject({firstPage:5,lastPage:6});
  expect(corpus.readBlocks('a', { page: 5 }).entries).toEqual([]);
  expect(corpus.blocks.map(b => b.type)).toEqual(['text','formula','annotation','table']);
  expect(corpus.blocks[2].target).toBe(page.indexOf(latex));
  for (const b of corpus.blocks) {
    expect(b.page).toBe(6);
    expect(page.slice(b.start,b.end)).toBe(b.text);
  }
  expect(corpus.blocks.map(b => b.id)).toEqual(pageBlocks(page,6).map(b => b.id));
  expect(corpus.chunks[0].pageOffset).toBe(corpus.chunks[0].start - 1);
});

it('Markdown 跳过代码围栏，识别标题、图示与紧邻的表格', () => {
  const md = '# OLS\n~~~tex\n$x$\n~~~\n【图示】X → y\n' + table;
  expect(pageBlocks(md,1).map(b => b.type)).toEqual(['heading','text','diagram','table']);
  expect(pageBlocks('X | y\n\n---|---',1).some(b => b.type === 'table')).toBe(false);
});

it.each([['get_formula',latex],['get_table',table],['read_page_blocks','文字层📝']])('%s 只登记返回的块，生成可核对的编号', (tool, expected) => {
  const corpus = createCorpus([snapshot()]);
  const { result } = executeTool(corpus,tool,JSON.stringify({ documentId:'a', page:6 }));
  expect(result).toMatchObject({blocks:expect.arrayContaining([expect.objectContaining({quotes:{'R1.1':expected}})])});
  expect(resolveCitation(corpus,corpus.citations.get('R1.1')!).evidence.text).toBe(expected);
  expect(corpus.read.size).toBe(tool === 'read_page_blocks' ? 4 : 1);
});

it.each([{documentId:'b'}, {documentId:'a',page:4}, {documentId:'a',page:7}, {documentId:'a',blockId:'p6-2'},
  {documentId:'a',cursor:42}, {documentId:'a',page:0}, {documentId:'a',image:true}])('拒绝越权范围、错误类型和额外参数 %j', args => {
  const corpus = createCorpus([snapshot()]);
  expect(() => executeTool(corpus,'get_formula',JSON.stringify(args))).toThrow();
  expect(corpus.read.size).toBe(0);
});

it('跨长块重读不授予后续分片或相邻正文，即使请求了邻居', () => {
  const doc = snapshot('前文\n$$\n' + 'x'.repeat(899) + '📝' + 'a'.repeat(6100) + '\n$$\n尾部');
  const corpus = createCorpus([doc]);
  const first = corpus.readBlocks('a', { page: 5, kind: 'formula' });
  expect(first.nextCursor).toBeGreaterThan(0);
  const e = first.entries[0].evidence;
  expect(preservedPassages(corpus)).toContainEqual(e);
  const next = createCorpus([doc]);
  expect(() => resolveCitation(next,{evidenceId:e.evidenceId,quote:'x'})).toThrow();
  expect(next.passage(e.chunkId,1)).toEqual([e]);
  expect(next.read.size).toBe(1);
  expect(() => resolveCitation(next,{evidenceId:e.evidenceId,quote:'尾部'})).toThrow();
  expect(() => resolveCitation(next,{evidenceId:first.entries[1].evidence.evidenceId,quote:'a'})).toThrow();
  expect(createCorpus([{...doc,id:'b'}]).hasPassage(e.chunkId)).toBe(false);
});

it('区域工具只登记已确认且相交的整块，不从无坐标的相邻原文取证', () => {
  const doc = snapshot('公式 其他');
  const corpus = createCorpus([{...doc,layout:{5:[{start:0,end:2,type:'formula',region:[0,0,.4,.4]}]}}]);
  const inspect = (region:number[]) => executeTool(corpus,'inspect_page_region',JSON.stringify({documentId:'a',page:5,region})).result;
  expect(() => inspect([.5,0,.3,1])).toThrow();
  expect(inspect([.4,.4,1,1])).toMatchObject({blocks:[]});
  expect(corpus.read.size).toBe(0);
  expect(inspect([0,0,.2,.2])).toMatchObject({blocks:[{quotes:{'R1.1':'公式'}}]});
  expect(corpus.read.size).toBe(1);
});

it('即使正文 hash 不变，改过范围的旧块也不能恢复为更长的证据', () => {
  const doc = snapshot('x=1 y=2');
  const block = {start:0,end:3,type:'formula' as const};
  const id = createCorpus([{...doc,layout:{5:[block]}}]).readBlocks('a').entries[0].evidence.chunkId;
  expect(createCorpus([{...doc,layout:{5:[{...block,end:7}]}}]).hasPassage(id)).toBe(false);
  expect(() => createCorpus([{...doc,normalizedContent:'x=2'}])).toThrow(/版本/);
});

it('裁剪快照不含页外布局和识别草稿，拒绝伪造偏移、类型或页码', async () => {
  const source = scopePdf({id:'a',title:'OLS',format:'pdf',content:'其他\f' + page, pdfLayout:{1:[]},
    pdfReview:{2:{text:'隐藏草稿',uncertain:[]}}},{from:2,to:2});
  const input = await createAgentInput('a',[source],'公式',[]);
  expect(input.documents[0].layout).toEqual({});
  expect(JSON.stringify(input)).not.toContain('隐藏草稿');
  const e = createCorpus(input.documents).readBlocks('a', { page: 2, kind: 'formula' }).entries[0].evidence;
  verifyEvidence(input, evidenceSchema.parse(e));
  expect(() => verifyEvidence(input,{...e,pageOffset:0})).toThrow();
  expect(() => verifyEvidence(input,{...e,blockType:'table'})).toThrow();
  expect(evidenceSchema.safeParse({...e,blockId:undefined}).success).toBe(false);
  expect(evidenceSchema.safeParse({...e,page:1}).success).toBe(false);
});

it('拒绝跨页、重叠、无效关联和不存在的定向块', () => {
  const doc = snapshot('OLS');
  const b = {start:0,end:3,type:'text'};
  for (const layout of [{6:[b]}, {5:[b,b]}, {5:[{...b,end:4}]}, {5:[{...b,type:'annotation',target:2}]}]) {
    expect(snapshotSchema.safeParse({...doc,layout}).success).toBe(false);
  }
  expect(snapshotSchema.safeParse({...doc,focusBlock:'p5-2'}).success).toBe(false);
});

it.each([{kind:'html',html:'<script>'},{kind:'note',onclick:'run()'},
  {kind:'table',headers:['x','y'],rows:[['a','b','c']]},{kind:'derivation',steps:[]}])('拒绝非法图元 %j', item => {
  expect(boardItem.safeParse({id:'b',label:'OLS',...item}).success).toBe(false);
});
