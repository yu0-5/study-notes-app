// @vitest-environment node
import { createCorpus, hashDocument } from '../agent/corpus.js';
import { expect, it, vi } from 'vitest';
import { checkedFollowUp, deepSeekLessonModel, demoLessonModel, formulaPlan, parseLessonArguments } from './model.js';
import { collectEvidence } from './graph.js';
import { requestToolReply } from '../agent/modelAdapter.js';
import { createLessonService } from './service.js';
import type { LessonAction } from '../../shared/lesson.js';

vi.mock('../agent/modelAdapter.js', () => ({ requestToolReply: vi.fn() }));

it('判分 JSON 损坏仅用一次简化格式重试，仍失败则保留原题，重新提交才能推进', async () => {
  const service = createLessonService({ ...demoLessonModel, grade: deepSeekLessonModel.grade }, () => () => {}, 'demo');
  const signal = new AbortController().signal;
  const text = '计量决定记录的金额，会计确认决定是否记录。';
  let current = await service.start({ requestId: crypto.randomUUID(), taskType: 'study_materials',
    goal: '会计计量', primaryDocumentId: 'a', history: [], documents: [
      { id: 'a', title: '教材', format: 'text', normalizedContent: text, contentHash: hashDocument(text) },
    ] }, signal);
  const send = (action: LessonAction['action']) => service.send(current.lessonId, {
    actionId: crypto.randomUUID(), turn: current.turn, cueId: current.cue?.id ?? null, action,
  }, signal);
  while (current.phase === 'presenting') current = await send({ type: 'played' });
  const mock = vi.mocked(requestToolReply);
  const names: string[] = [];
  mock.mockImplementation(async (_, __, options) => {
    const name = options.toolChoice!.function.name;
    names.push(name);
    const result = { verdict: 'needs_practice', feedback: '题目问金额，应该用计量。', takeaway: '金额对应计量',
      sourceRef: 'R1.1', nextPrompt: '是否记录属于哪一步？', nextCriterion: '确认' };
    const args = names.length === 4 ? JSON.stringify(result) : '{"verdict":';
    return { model: 'fixture', content: '', outputTokens: 12, toolCalls: [
      { id: 't', type: 'function', function: { name, arguments: args } },
    ] };
  });
  const answer = { type: 'answer', text: '确认' } as const;
  await expect(send(answer)).rejects.toThrow(/课堂参数格式/);
  expect(names).toEqual(['check_understanding', 'repair_feedback']);
  expect(service.read(current.lessonId)).toEqual(current);
  current = await send(answer);
  expect(names).toHaveLength(4);
  expect(current.latestAnswer?.verdict).toBe('needs_practice');
  expect(current.cue?.citations[0].quote).toBe(text);
  expect(current.cue?.board[0].label).toBe('金额对应计量');
  expect((await send({ type: 'played' })).question).toBe('是否记录属于哪一步？');
});

it('在后部章节点选公式，优先给模型原式、关联批注和附近的定义与符号表', () => {
  const formula = '$$x_i^2=4$$';
  const text = ['# 导论\n无关话题', '# 二\n其他', '# 三\n其他内容', '# 例题\n紧邻的条件。', formula,
    '【批注】取正根', '|变量|含义|\n|---|---|\n|x|长度|', '# 后续\n其他公式的推导'].join('\n\n');
  const corpus = createCorpus([{ id: 'a', title: '讲义', format: 'markdown', normalizedContent: text,
    contentHash: hashDocument(text), focusBlock: 'p1-' + text.indexOf(formula) }]);
  const { evidence } = collectEvidence(corpus, '讲解选中的公式，逐步推导', 'a');
  expect(evidence.map(e => e.blockType)).toEqual(['formula', 'annotation', 'text', 'table']);
  expect(evidence.every(e => corpus.read.has(e.evidenceId))).toBe(true);
  expect(evidence[2].text).toContain('紧邻的条件');
});

it('真实课堂适配器只接受本轮引用编号，恢复连续原文并拒绝伪造编号和不宜朗读的讲稿', async () => {
  const text = '原文保留  两个空格，状态提升让两个组件共享数据。';
  const corpus = createCorpus([{ id: 'a', title: '讲义', format: 'markdown', normalizedContent: text, contentHash: hashDocument(text) }]);
  const evidence = collectEvidence(corpus, '状态提升', 'a').evidence;
  const input = { evidence, goal: '状态提升', weakMatch: false, history: [], current: '共享数据', question: '哪两个组件？' };
  const output = (ref: string, narration = '讲义没有列出名称。') => {
    const data = { title: '例子', narration, board: [{ kind: 'note', label: '共享数据', id: 'note' }], citations: [{ ref }] };
    vi.mocked(requestToolReply).mockResolvedValueOnce({ model: 'test', content: '', outputTokens: 1,
      toolCalls: [{ id: 't', type: 'function', function: { name: 'explain_question', arguments: JSON.stringify(data) } }] });
    return deepSeekLessonModel.reply(input, new AbortController().signal);
  };
  expect((await output('R1.1')).citations).toEqual([{ evidenceId: evidence[0].evidenceId, quote: text }]);
  const [messages, , options] = vi.mocked(requestToolReply).mock.calls[0];
  expect(messages[1].content).toContain('"R1.1"');
  expect(messages[1].content).not.toContain(evidence[0].contentHash);
  expect(JSON.stringify(options.tools)).toContain('"ref"');
  await expect(output('R7.1')).rejects.toThrow(/编号/);
  await expect(output('R1.1', '直接读出 $\\hat\\beta$。')).rejects.toThrow(/口语/);
});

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

it('补讲后的新题过长时沿用原题复查，不接受超长引文编号或损坏反馈', () => {
  const previous = { question: '为什么状态不能各存一份？', criterion: '说明状态同步问题' };
  const grade = { verdict: 'needs_practice',
    feedback: { title: '再想一想', narration: '重复保存会导致状态不同步。', board: [], citations: [] },
    nextCheck: { prompt: '题'.repeat(221), criterion: '说明单一数据源' } };
  const retry = checkedFollowUp(grade, previous);
  expect(retry.nextCheck).toEqual({ prompt: previous.question, criterion: previous.criterion });
  expect(retry.feedback).toEqual(grade.feedback);
  const valid = { ...grade, nextCheck: { ...grade.nextCheck, prompt: '另一道题' } };
  expect(checkedFollowUp(valid, previous)).toEqual(valid);
  expect(() => checkedFollowUp({ ...grade, feedback: { ...grade.feedback, narration: '' } }, previous)).toThrow();
  expect(() => checkedFollowUp({ ...grade, feedback: { ...grade.feedback,
    citations: [{ evidenceId: 'x'.repeat(221), quote: '状态同步' }] } }, previous)).toThrow();
});

it('仅容忍一个多余右括号，拒绝截断、拼接或其它尾随内容', () => {
  const valid = '{"nested":{"text":"}的含义"}}';
  expect(parseLessonArguments(valid + '}')).toEqual(parseLessonArguments(valid));
  for (const raw of [valid.slice(0, -1), valid + valid, valid + '}}', valid + '说明']) {
    expect(() => parseLessonArguments(raw)).toThrow(SyntaxError);
  }
});
