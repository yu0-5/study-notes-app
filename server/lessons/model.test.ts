// @vitest-environment node
import { createCorpus, hashDocument } from '../agent/corpus.js';
import { expect, it } from 'vitest';
import { formulaPlan, parseLessonArguments } from './model.js';

it('定向推导复用唯一的原式证据，拒绝缺步骤和错误转义', () => {
  const text = '$\\hat\\beta=x_i$';
  const corpus = createCorpus([{id:'a',title:'OLS',format:'markdown',normalizedContent:text,contentHash:hashDocument(text)}]);
  const source = corpus.readBlocks('a').entries[0].evidence;
  const steps = [{latex:'b=x',reason:'代入'}, {latex:'x=1',reason:'约分'}];
  const outline = {title:'OLS', introduction:'符号',reasoning:'理由',steps, conclusion:'条件',
    takeaway:'结论',check:{prompt:'为何？',criterion:'说明理由'},limitations:[]};
  const plan = formulaPlan(outline,source);
  expect(plan.segments.map(s=>s.board[0].kind)).toEqual(['formula','derivation','note']);
  expect(plan.segments.every(s=>s.citations[0].quote === text)).toBe(true);
  expect(() => formulaPlan({...outline,steps:[]}, source)).toThrow();
  expect(() => formulaPlan({...outline,steps:[...steps,{latex:'\beta',reason:'丢失反斜杠'}]},source)).toThrow();
});

it('仅容忍一个多余右括号，拒绝截断、拼接或其它尾随内容', () => {
  const valid = '{"nested":{"text":"}的含义"}}';
  expect(parseLessonArguments(valid + '}')).toEqual(parseLessonArguments(valid));
  for (const raw of [valid.slice(0, -1), valid + valid, valid + '}}', valid + '说明']) {
    expect(() => parseLessonArguments(raw)).toThrow(SyntaxError);
  }
});
