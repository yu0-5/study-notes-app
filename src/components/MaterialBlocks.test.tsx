import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { pageBlocks } from '../../shared/blocks';
import { reviewText, type Transcription } from '../../shared/vision';
import { updatePdfPage } from '../utils/pdfReview';
import { saveWorkspace, loadWorkspace } from '../services/workspaceStorage';
import { lessonNote } from '../features/lesson/lessonNote';
import { DocumentReader } from './DocumentReader';
import { PdfRecognition } from './PdfRecognition';
import RichMarkdown from './RichMarkdown';

afterEach(() => { cleanup(); localStorage.clear(); });
const doc = {id:'ols',title:'手写',content:'\f旧文字',format:'pdf' as const};
const blocks: Transcription['blocks'] = [
  {type:'heading',text:'估计'},
  {type:'formula',text:'\\frac{x_i^2}{y}',region:[.1,.2,.8,.3]},
  {type:'annotation',text:'非零',target:1},
];
const draft = {blocks,uncertain:[],text:reviewText({blocks,uncertain:[]})};

it('校对后追加至原文字层，刷新恢复坐标、批注和带板书及出处的课堂笔记', () => {
  const pending = updatePdfPage(doc,{type:'stage',page:2,draft});
  expect(pending.content).toBe(doc.content);
  const updated = updatePdfPage(pending,{type:'confirm',page:2,text:draft.text});
  const note = lessonNote({id:'c',title:'估计',kind:'main',narration:'代入',board:[
    {kind:'derivation',id:'d',label:'演算',steps:[{latex:blocks[1].text,reason:'分母非零'}]},
    {kind:'table',id:'t',label:'条件',headers:['变量','限制'],rows:[['y','非零']]},
  ],citations:[{quote:'旧文字',evidenceId:'e',evidence:{documentId:'ols',title:'手写',page:2,pageOffset:0,
    text:'旧文字',evidenceId:'e',contentHash:'a'.repeat(64),chunkId:'e',start:1,end:4,lineStart:1,lineEnd:1}}]});
  expect(saveWorkspace([updated],{ols:note})).toBe(1);
  const {documents,notes} = loadWorkspace();
  expect(documents[0].pdfReview).toBeUndefined();
  const source = documents[0].content.split('\f')[1];
  const parsed = pageBlocks(source,2,documents[0].pdfLayout?.[2]);
  expect(parsed.map(b=>b.type)).toEqual(['text','heading','formula','annotation']);
  expect(parsed[2].region).toEqual(blocks[1].region);
  expect(parsed[3].target).toBe(parsed[2].start);
  expect(notes.ols).toContain('分母非零');
  const {container} = render(<RichMarkdown content={notes.ols} />);
  expect(container.querySelector('.katex .mfrac')).toBeTruthy();
  expect(container.querySelector('table')).toBeTruthy();
  expect(container.querySelector('a')?.hash).toContain('#study-pdf?');
});

it('删除目标后不把批注暗中指向邻块，删除更早块时更新零基索引', () => {
  const onUpdate = vi.fn();
  render(<PdfRecognition doc={{...doc,pdfReview:{2:draft}}} pages={['','旧文字']} page={2}
    clearRegion={vi.fn()} onPage={vi.fn()} onUpdate={onUpdate} onConfirmed={vi.fn()} />);
  fireEvent.click(screen.getByText('核对文字'));
  const buttons = screen.getAllByText('移除本块');
  fireEvent.click(buttons[0]);
  expect(onUpdate.mock.calls[0][1].draft.blocks[1].target).toBe(0);
  fireEvent.click(buttons[1]);
  const staged = updatePdfPage(doc,onUpdate.mock.calls[1][1]);
  const updated = updatePdfPage(staged,{type:'confirm',page:2,text:staged.pdfReview![2].text});
  expect(pageBlocks(updated.content.split('\f')[1],2,updated.pdfLayout![2]).at(-1)?.target).toBeUndefined();
});

it('旧版草稿和无布局的本地存档仍可读，坏布局不污染原文', () => {
  for (const pdfLayout of [undefined,{2:[{type:'text',start:1,end:100}]}]) {
    localStorage.setItem('study-workspace-v1',JSON.stringify({documents:[{...doc,pdfLayout,
      pdfReview:{1:{text:'旧草稿',uncertain:[]}}}],notes:{ols:'原笔记'}}));
    const loaded = loadWorkspace();
    expect(loaded.documents[0].pdfReview?.[1].text).toBe('旧草稿');
    expect(loaded.documents[0].pdfLayout).toBeUndefined();
    expect(loaded.documents[0].content).toBe(doc.content);
    expect(loaded.notes.ols).toBe('原笔记');
  }
});

it('Markdown 公式和表格都能定向开课，保留原文与偏移', () => {
  const teach = vi.fn();
  const content = '# OLS\n\n$x_i^2$\n\n|a|b|\n|---|---|\n|1|2|';
  render(<DocumentReader document={{...doc,format:'markdown',content}} actions={{teach}} page={1} onPage={vi.fn()} />);
  fireEvent.click(screen.getByText('讲解公式'));
  fireEvent.click(screen.getByText('讲解表格'));
  expect(teach.mock.calls[0][0]).toMatchObject({type:'formula',text:'$x_i^2$',start:7});
  expect(teach.mock.calls[1][0].type).toBe('table');
});

it('KaTeX 畸形分式降级，HTML、图片及不可信链接不执行', () => {
  const {container} = render(<RichMarkdown content={'$\\frac{1}{$\n\n<script>alert(1)</script>\n\n![x](https://example.com/a)\n\n$\\href{javascript:alert(1)}{x}$'} />);
  expect(container.querySelector('.katex-error')?.textContent).toContain('frac');
  expect(container.querySelector('script,img,a[href^="javascript"]')).toBeNull();
});
