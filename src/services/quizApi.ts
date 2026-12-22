import { apiFetch } from './apiClient';
import { gradeResult, quizPaper, score, type Choice, type QuizPaper, type QuizRequest } from '../../shared/quiz';
import { pageAt } from '../../shared/pdf';
import type { DocumentSnapshot } from '../../shared/agent';

async function post(path: string, data: unknown, signal: AbortSignal): Promise<unknown> {
  const response = await apiFetch('/api/quizzes' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data), signal: AbortSignal.any([signal, AbortSignal.timeout(path ? 15000 : 130000)]),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(body && typeof body === 'object' && 'message' in body && typeof body.message === 'string'
      ? body.message : '测验服务暂不可用，请检查后端');
  }
  return body;
}

export async function requestQuiz(input: QuizRequest, signal: AbortSignal) {
  const result = quizPaper.safeParse(await post('', input, signal));
  if (!result.success || result.data.documentId !== input.document.id || result.data.contentHash !== input.document.contentHash ||
    result.data.questions.length > input.count) throw new Error('题目与本次资料不匹配，请重新出题');
  return result.data;
}

export async function submitQuiz(paper: QuizPaper, source: DocumentSnapshot, answers: Choice[], signal: AbortSignal) {
  const result = gradeResult.safeParse(await post('/grade', { id: paper.id, answers }, signal));
  if (!result.success || result.data.id !== paper.id || result.data.questions.length !== paper.questions.length ||
    result.data.correct !== score(result.data.questions, answers)) throw new Error('判分结果异常，请重试');
  result.data.questions.forEach((question, i) => {
    const e = question.evidence;
    const original = paper.questions[i];
    if (question.stem !== original.stem || question.options.some((opt, j) => opt !== original.options[j]) ||
        e.end > source.normalizedContent.length || e.documentId !== source.id || e.contentHash !== source.contentHash ||
        source.normalizedContent.slice(e.start, e.end) !== e.text ||
        e.page !== (source.format === 'pdf' ? pageAt(source.normalizedContent, source.firstPage!, e.start, e.end) : undefined)) {
      throw new Error('题目或引用与原文不一致，未写入错题');
    }
  });
  return result.data;
}
