import { expect, it } from 'vitest';
import type { StudyDocument } from '../types/document';
import { getGenerationSource } from './generationRange';

const document = (content: string): StudyDocument => ({
  id: 'a', projectId: 'project-default', title: '资料', content, format: 'text',
});

it.each([
  ['whole', 50_000, true], ['whole', 50_001, false],
  ['selection', 20_000, true], ['selection', 20_001, false],
] as const)('%s 模式 %i 码点的前端预算检查：%s', (mode, count, allowed) => {
  const content = '字'.repeat(count);
  const source = getGenerationSource(document(content), { documentId: 'a', mode, start: 0, end: content.length });
  expect(source.count).toBe(count);
  expect(source.limit).toBe(mode === 'whole' ? 50_000 : 20_000);
  expect(source.error === '').toBe(allowed);
});

it.each([['whole', 50_000], ['selection', 20_000]] as const)(
  '%s 模式按码点允许恰好 %i 个 emoji，不把 UTF-16 长度当字符数', (mode, count) => {
    const content = '😀'.repeat(count);
    const source = getGenerationSource(document(content), { documentId: 'a', mode, start: 0, end: content.length });
    expect(content.length).toBe(count * 2);
    expect(source.count).toBe(count);
    expect(source.error).toBe('');
  },
);

it('在超长原文中选取合法片段仍可使用，CRLF 与 emoji 的位置口径保持一致', () => {
  const source = getGenerationSource(document('甲\r\n😀乙' + '字'.repeat(60_000)), {
    documentId: 'a', mode: 'selection', start: 2, end: 5,
  });
  expect(source).toEqual({ text: '😀乙', count: 2, limit: 20_000, error: '' });
});
