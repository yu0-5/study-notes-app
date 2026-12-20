// @vitest-environment node
import { expect, it } from 'vitest';
import { parseLessonArguments } from './model.js';

it('仅容忍一个多余右括号，拒绝截断、拼接或其它尾随内容', () => {
  const valid = '{"nested":{"text":"}的含义"}}';
  expect(parseLessonArguments(valid + '}')).toEqual(parseLessonArguments(valid));
  for (const raw of [valid.slice(0, -1), valid + valid, valid + '}}', valid + '说明']) {
    expect(() => parseLessonArguments(raw)).toThrow(SyntaxError);
  }
});
