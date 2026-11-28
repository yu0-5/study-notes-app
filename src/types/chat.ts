import type { ChatMode, StudyChatInput } from '../../shared/chat';

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: 'waiting' | 'streaming' | 'completed' | 'stopped' | 'error';
  contextTruncated?: boolean;
  error?: string;
  mode?: ChatMode;
  model?: string;
  input?: StudyChatInput;
};
