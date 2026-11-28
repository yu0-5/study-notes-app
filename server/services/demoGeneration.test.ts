// @vitest-environment node
import { expect, it } from 'vitest';
import { buildDemoDraft } from './demoGeneration.js';
import type { GenerationInput } from '../validators/generationInput.js';

it.each([['whole', 50_000], ['selection', 20_000]] as const)(
  '%s 模式长输入的模拟候选明确标注节选，且仍可追加到空笔记', (mode, count) => {
    const sourceText = '😀'.repeat(count);
    const input: GenerationInput = {
      requestId: '550e8400-e29b-41d4-a716-446655440000', documentId: 'a', documentTitle: '资料',
      sourceText, characterCount: count, createdAt: '2026-11-24T00:00:00.000Z',
      preferences: { goal: 'understand', level: 'beginner', detail: 'concise' },
      range: { documentId: 'a', mode, start: 0, end: sourceText.length },
    };
    const draft = buildDemoDraft(input);
    expect(draft).toContain('仅展示前 2000 个字符');
    expect(draft).toContain('😀'.repeat(2000));
    expect(draft).not.toContain('😀'.repeat(2001));
    expect(Array.from(draft).length).toBeLessThan(20_000);
    expect(input.sourceText).toBe(sourceText);
  },
);
