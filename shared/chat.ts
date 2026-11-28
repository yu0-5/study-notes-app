import { GENERATION_SOURCE_LIMITS, LEARNING_REQUEST_LIMIT } from './generation.js';

export const CHAT_SOURCE_LIMIT = GENERATION_SOURCE_LIMITS.whole;
export const CHAT_QUESTION_LIMIT = LEARNING_REQUEST_LIMIT;
export const CHAT_HISTORY_LIMIT = 12000;
export const CHAT_HISTORY_TURNS = 4;
export const CHAT_VISIBLE_MESSAGES = 20;

export type ChatMode = 'demo' | 'ai';
export type StudyChatTurn = { question: string; answer: string; truncated?: boolean };
export type StudyChatInput = {
  requestId: string;
  documentId: string;
  documentTitle: string;
  sourceText: string;
  question: string;
  history: StudyChatTurn[];
};
