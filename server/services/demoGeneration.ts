import type { GenerationInput } from '../validators/generationInput.js';

export function buildDemoDraft(input: GenerationInput): string {
  const { preferences } = input;

  const goalLabels = {
    understand: '理解知识',
    review: '复习回顾',
    interview: '面试准备',
  };

  const learningTasks = {
    understand: '用自己的话解释核心概念，并补充一个例子。',
    review: '提炼关键结论，整理容易遗忘和混淆的地方。',
    interview: '整理回答提纲，并列出需要进一步解释的原理。',
  };

  // 模拟模板只引用节选，避免更大的输入让候选超过个人笔记上限。
  const sourceCharacters = Array.from(input.sourceText);
  const isExcerpt = sourceCharacters.length > 2000;
  const quotedSource = sourceCharacters.slice(0, 2000).join('')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

  return [
    '# 模拟候选笔记',
    '',
    '这是用于联调的模板输出，尚未调用 AI，不是自动总结结果。',
    '',
    '## 本次学习配置',
    '',
    ...(input.learningRequest?.trim()
      ? ['学习诉求：', '', input.learningRequest.trim()]
      : [`- 学习目标：${goalLabels[preferences.goal]}`,
        `- 当前基础：${preferences.level === 'beginner' ? '初次学习' : '已经学过'}`,
        `- 内容详略：${preferences.detail === 'concise' ? '简洁' : '详细'}`]),
    '',
    isExcerpt ? '## 本次输入原文（仅展示前 2000 个字符）' : '## 本次输入原文',
    '',
    quotedSource,
    '',
    '## 待完成的整理任务',
    '',
    input.learningRequest?.trim() ? '请核对原文，再按上面的学习诉求整理笔记。' : learningTasks[preferences.goal],
  ].join('\n');
}
