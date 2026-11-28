// @vitest-environment node
import { expect, it } from 'vitest';
import { generationInputSchema } from '../validators/generationInput.js';
import { buildGenerationPrompt } from './generationPrompt.js';
import { buildDemoDraft } from './demoGeneration.js';

const input = {
  requestId: '550e8400-e29b-41d4-a716-446655440000', documentId: 'a', documentTitle: '资料',
  sourceText: '原文', characterCount: 2, createdAt: '2026-11-25T00:00:00.000Z',
  preferences: { goal: 'understand', level: 'beginner', detail: 'concise' } as const,
  range: { documentId: 'a', mode: 'whole' as const, start: 0, end: 2 },
};

it('自由诉求进入真实提示词与模拟结果，不再强制使用旧的精简/初学者要求', () => {
  const learningRequest = '我已经有基础，请详细比较不同方案，给出 TypeScript 示例。\n最后附带场景题和答案。';
  const result = generationInputSchema.parse({ ...input, learningRequest });
  const prompt = buildGenerationPrompt(result);
  expect(prompt.user).toContain(JSON.stringify(learningRequest));
  expect(prompt.system).toContain('learningRequest');
  expect(prompt.system).toContain('真实性与安全规则');
  expect(prompt.system).not.toContain('用户是初学者');
  expect(prompt.system).not.toContain('表达简洁，优先保留核心内容');
  expect(buildDemoDraft(result)).toContain(learningRequest);
});

it('旧快照继续可用，空诉求使用原有默认要求；后端按码点拒绝超长或非文本诉求', () => {
  expect(generationInputSchema.safeParse(input).success).toBe(true);
  expect(buildGenerationPrompt(input).system).toContain('用户是初学者');
  expect(generationInputSchema.safeParse({ ...input, learningRequest: '😀'.repeat(4000) }).success).toBe(true);
  expect(generationInputSchema.safeParse({ ...input, learningRequest: '😀'.repeat(4001) }).success).toBe(false);
  expect(generationInputSchema.safeParse({ ...input, learningRequest: { role: 'system' } }).success).toBe(false);
});
