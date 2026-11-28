import { expect, it } from 'vitest';
import { buildChatHistory, createChatInput } from './studyChatInput';
import type { ChatMessage } from '../types/chat';
import { CHAT_HISTORY_LIMIT } from '../../shared/chat';

function turn(index: number, answer = `回答${index}`): ChatMessage[] {
  return [
    { id: `u${index}`, role: 'user', content: `问题${index}`, mode: 'ai', status: 'completed' },
    { id: `a${index}`, role: 'assistant', content: answer, mode: 'ai', status: 'completed' },
  ];
}
it('仅带最近四轮，按时间顺序保持完整问答对', () => {
  expect(buildChatHistory([1, 2, 3, 4, 5].flatMap((i) => turn(i))))
    .toEqual([2, 3, 4, 5].map((i) => ({ question: `问题${i}`, answer: `回答${i}` })));
});
it.each(['waiting', 'streaming', 'stopped', 'error'] as const)('排除 %s 片段和模拟消息', (status) => {
  const partial = turn(2); partial[1].status = status;
  const simulated = turn(3).map((m) => ({ ...m, mode: 'demo' as const }));
  expect(buildChatHistory([...turn(1), ...partial, ...simulated]))
    .toEqual([{ question: '问题1', answer: '回答1' }]);
});
it('预算不足时保留有标记的首尾摘录，最新长回答不会清空全部上下文', () => {
  const longAnswer = '开头依据' + '😀'.repeat(13000) + '末尾结论';
  const messages = [...turn(1), ...turn(2, longAnswer)];
  const history = buildChatHistory(messages);
  expect(history).toHaveLength(1);
  expect(history[0].question).toBe('问题2');
  expect(history[0].truncated).toBe(true);
  expect(history[0].answer.startsWith('开头依据')).toBe(true);
  expect(history[0].answer.endsWith('末尾结论')).toBe(true);
  expect(history[0].answer).toContain('已省略中间内容');
  expect(Array.from(history[0].question + history[0].answer)).toHaveLength(CHAT_HISTORY_LIMIT);
  expect(messages.at(-1)?.content).toBe(longAnswer);
});
it('较早轮次只使用剩余预算，较新的完整问答保持原样及时间顺序', () => {
  const history = buildChatHistory([...turn(1, '字'.repeat(7000)), ...turn(2, '答'.repeat(7000))]);
  expect(history).toHaveLength(2);
  expect(history[0].truncated).toBe(true);
  expect(history[1]).toEqual({ question: '问题2', answer: '答'.repeat(7000) });
  expect(history.reduce((count, item) => count + Array.from(item.question + item.answer).length, 0))
    .toBeLessThanOrEqual(CHAT_HISTORY_LIMIT);
});
it('输入固定原文并统一换行，请求 ID 每次不同，不修改资料或消息', () => {
  const doc = { id: 'a', title: '资料', projectId: 'project-default', content: '甲\r\n乙\r丙', format: 'text' as const };
  const first = createChatInput(doc, '问题', turn(1));
  expect(first.sourceText).toBe('甲\n乙\n丙');
  expect(first.requestId).not.toBe(createChatInput(doc, '问题', []).requestId);
  expect(doc.content).toBe('甲\r\n乙\r丙');
});
