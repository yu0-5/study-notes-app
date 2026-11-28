import {
  CHAT_HISTORY_LIMIT, CHAT_HISTORY_TURNS, CHAT_QUESTION_LIMIT,
  type StudyChatInput, type StudyChatTurn,
} from '../../shared/chat';
import type { ChatMessage } from '../types/chat';
import type { StudyDocument } from '../types/document';

const EXCERPT_MARKER = '\n\n[历史回答过长，已省略中间内容]\n\n';
const MIN_EXCERPT_LENGTH = 128;

export function buildChatHistory(messages: ChatMessage[]): StudyChatTurn[] {
  const history: StudyChatTurn[] = [];
  let count = 0;
  for (let index = messages.length - 1; index > 0; index--) {
    const answer = messages[index];
    const question = messages[index - 1];
    if (answer.role !== 'assistant' || answer.status !== 'completed' || answer.mode !== 'ai' ||
        question.role !== 'user' || question.status !== 'completed' || question.mode !== 'ai') continue;
    if (history.length >= CHAT_HISTORY_TURNS) break;
    const questionLength = Array.from(question.content).length;
    if (!question.content.trim() || !answer.content.trim() ||
        questionLength > CHAT_QUESTION_LIMIT) continue;
    const answerPoints = Array.from(answer.content);
    const size = questionLength + answerPoints.length;
    if (count + size > CHAT_HISTORY_LIMIT) {
      const available = CHAT_HISTORY_LIMIT - count - questionLength;
      if (available < MIN_EXCERPT_LENGTH) break;
      // 保留最新有效问答的首尾信息；标记也计入预算，不生成未经验证的摘要。
      const excerptLength = available - Array.from(EXCERPT_MARKER).length;
      const headLength = Math.ceil(excerptLength / 2);
      const tailLength = excerptLength - headLength;
      history.unshift({ question: question.content, truncated: true,
        answer: answerPoints.slice(0, headLength).join('') + EXCERPT_MARKER + answerPoints.slice(-tailLength).join('') });
      break;
    }
    history.unshift({ question: question.content, answer: answer.content });
    count += size;
    index--;
  }
  return history;
}

export function createChatInput(document: StudyDocument, question: string, messages: ChatMessage[]): StudyChatInput {
  return {
    requestId: crypto.randomUUID(), documentId: document.id,
    documentTitle: document.title.trim() || '未命名资料',
    sourceText: document.content.replace(/\r\n?/g, '\n'),
    question, history: buildChatHistory(messages),
  };
}
