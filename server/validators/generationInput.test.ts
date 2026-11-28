// @vitest-environment node
import { expect, it } from 'vitest';
import { generationInputSchema } from './generationInput.js';

function snapshot(sourceText: string, mode: 'whole' | 'selection') {
  return {
    requestId: '550e8400-e29b-41d4-a716-446655440000', documentId: 'a', documentTitle: '资料',
    sourceText, characterCount: Array.from(sourceText).length, createdAt: '2026-11-24T00:00:00.000Z',
    preferences: { goal: 'understand', level: 'beginner', detail: 'concise' },
    range: { documentId: 'a', mode, start: 0, end: sourceText.length },
  };
}

it.each([
  ['whole', 50_000, true], ['whole', 50_001, false],
  ['selection', 20_000, true], ['selection', 20_001, false],
] as const)('%s 模式 %i 码点的后端预算检查：%s', (mode, count, allowed) => {
  expect(generationInputSchema.safeParse(snapshot('字'.repeat(count), mode)).success).toBe(allowed);
});

it.each([['whole', 50_000], ['selection', 20_000]] as const)(
  '%s 模式支持 %i 个 emoji，同时拒绝把码元数冒充码点数', (mode, count) => {
    const input = snapshot('😀'.repeat(count), mode);
    expect(generationInputSchema.safeParse(input).success).toBe(true);
    expect(generationInputSchema.safeParse({ ...input, characterCount: input.sourceText.length }).success).toBe(false);
  },
);
