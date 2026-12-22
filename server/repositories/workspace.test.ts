import { describe, expect, it } from 'vitest';
import { notePatch, workspaceSchema } from '../../shared/workspace.js';

const doc = { id: 'book', title: '讲义', format: 'text', content: '需求随价格上升而降低。' };
const initial = { revision: 2, documents: [doc], notes: { book: '复习' } };
const card = { id: '3610b19d-b677-4c95-94cf-23626cf35698', documentId: 'book', front: '需求', back: '降低', quote: '价格上升' };

describe('账号工作区写入边界', () => {
  it('允许纯文本资料和引用原文的闪卡，兼容未创建计划和错题的存档', () => {
    const result = workspaceSchema.parse({ ...initial, cards: [card] });
    expect(result.cards).toEqual([card]);
    expect(result.mistakes).toEqual([]);
  });

  it.each([
    { documents: [doc, doc] }, { notes: { missing: '无来源' } },
    { userId: 'other' }, { uploads: { book: '768f0181-7379-4ed3-8b7b-f43df63f3133' } },
    { cards: [{ ...card, quote: '虚构' }] }, { cards: [card, { ...card, id: 'b5840119-f256-4626-88ec-089541cc9384' }] },
  ])('拒绝重复、越界或失去来源的数据 %#', extra => {
    expect(workspaceSchema.safeParse({ ...initial, ...extra }).success).toBe(false);
  });

  it('增量保存允许清空笔记，但必须指定修改对象和合法版本', () => {
    const patch = { revision: 1, notes: { book: '' } };
    expect(notePatch.parse(patch)).toEqual(patch);
    for (const invalid of [{ revision: -1 }, { revision: 1.1 }, { revision: '1' }, { notes: {} },
      { notes: { constructor: 'x' } }, { notes: { '../other': 'x' } }, { userId: 'other' }]) {
      expect(notePatch.safeParse({ ...patch, ...invalid }).success).toBe(false);
    }
  });
});
