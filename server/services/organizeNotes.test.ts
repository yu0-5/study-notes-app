// @vitest-environment node
import { expect, it } from 'vitest';
import { buildNoteOrganizationMessages, noteOrganizationSchema } from './organizeNotes.js';
const input = { requestId: '550e8400-e29b-41d4-a716-446655440000', documentId: 'a', documentTitle: '资料', sourceText: '摘录', question: '扩写成文章', history: [] };
it('整理只使用已有笔记，客户端问题不能覆盖服务端的克制编辑要求', () => {
  const messages = buildNoteOrganizationMessages(input);
  expect(messages[0].content).toContain('不要新增知识');
  expect(messages[0].content).toContain('保留全部独立知识点');
  expect(messages[1].content).not.toContain(input.question);
  expect(JSON.parse(messages[1].content).notes).toBe('摘录');
});
it('校验笔记预算与空历史', () => {
  expect(noteOrganizationSchema.safeParse(input).success).toBe(true);
  expect(noteOrganizationSchema.safeParse({ ...input, sourceText: '😀'.repeat(20000) }).success).toBe(true);
  expect(noteOrganizationSchema.safeParse({ ...input, sourceText: '字'.repeat(20001) }).success).toBe(false);
  expect(noteOrganizationSchema.safeParse({ ...input, history: [{ question: '问', answer: '答' }] }).success).toBe(false);
});
