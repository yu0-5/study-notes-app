import { z } from 'zod';
import { createSseParser } from '../../shared/sse.js';
import { requestDeepSeekCompletion, type CompletionMessage, type ModelToolCall } from '../services/deepSeekClient.js';
import { agentTools } from './tools.js';

export type ModelReply = { model: string; content: string; toolCalls: ModelToolCall[]; outputTokens: number | null; inputTokens?: number | null };
export type AgentModel = (messages: CompletionMessage[], signal: AbortSignal, maxTokens: number,
  options?: { reportOnly: boolean }) => Promise<ModelReply>;
const deltaSchema = z.object({ model: z.string().min(1), choices: z.array(z.object({ index: z.literal(0),
  delta: z.object({ content: z.string().nullish(), tool_calls: z.array(z.object({ index: z.number().int().min(0).max(3),
    id: z.string().optional(), type: z.literal('function').optional(),
    function: z.object({ name: z.string().optional(), arguments: z.string().optional() }).optional(),
  })).optional() }), finish_reason: z.string().nullable(),
})).max(1), usage: z.object({ prompt_tokens: z.number().int().nonnegative().optional(), completion_tokens: z.number().int().nonnegative() }).nullish() });

// 仅在指定唯一工具时允许增量读取参数。工具执行仍须等到整个响应通过 finish 校验。
export function createAgentModelParser(observer?: { name: string; write: (delta: string) => void }) {
  let observed = 0;
  let model = ''; let content = ''; let ended = false; let reason: string | null = null; let inputTokens: number | null = null; let outputTokens: number | null = null;
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  const parser = createSseParser(message => {
    if (ended) throw new Error('模型完成后仍返回额外消息');
    if (message.data === '[DONE]') { ended = true; return; }
    const data = deltaSchema.parse(JSON.parse(message.data));
    if (model && model !== data.model) throw new Error('模型信息不一致');
    model = data.model;
    if (data.usage) { outputTokens = data.usage.completion_tokens; inputTokens = data.usage.prompt_tokens ?? null; }
    if (!data.choices.length) return;
    if (reason !== null) throw new Error('模型结束后仍返回内容');
    const choice = data.choices[0];
    content += choice.delta.content ?? '';
    if (content.length > 20000) throw new Error('模型说明超过长度限制');
    for (const part of choice.delta.tool_calls ?? []) {
      const call = calls.get(part.index) ?? { id: '', name: '', arguments: '' };
      if (part.id) { if (call.id && call.id !== part.id) throw new Error('工具调用 ID 变化'); call.id = part.id; }
      call.name += part.function?.name ?? ''; call.arguments += part.function?.arguments ?? '';
      if (call.id.length > 200 || call.name.length > 100 || call.arguments.length > 60000) throw new Error('工具参数超过长度限制');
      calls.set(part.index, call);
      if (observer && (part.index !== 0 || !observer.name.startsWith(call.name))) throw new Error('流式工具调用与指定工具不符');
    }
    if (choice.finish_reason !== null) {
      if (!['stop', 'tool_calls'].includes(choice.finish_reason)) throw new Error('模型输出未完整结束或达到长度上限');
      reason = choice.finish_reason;
    }
    const selected = calls.get(0);
    if (observer && selected?.id && selected.name === observer.name && selected.arguments.length > observed) {
      observer.write(selected.arguments.slice(observed));
      observed = selected.arguments.length;
    }
  });
  return { push: parser.push, finish(): ModelReply {
    parser.finish();
    if (!ended || !reason || !model) throw new Error('模型流未完整结束');
    const toolCalls: ModelToolCall[] = [...calls].sort(([a], [b]) => a - b).map(([, c]) => {
      if (!c.id || !c.name || !c.arguments) throw new Error('工具调用不完整');
      return { id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } };
    });
    if (new Set(toolCalls.map(c => c.id)).size !== toolCalls.length || (reason === 'tool_calls') !== Boolean(toolCalls.length)) throw new Error('工具调用结束状态异常');
    return { model, content, toolCalls, outputTokens, inputTokens };
  } };
}

export const callAgentModel: AgentModel = async (messages, signal, maxTokens, options) => {
  // 非思考模式支持指定函数；收尾时不再给模型继续检索的选择。
  // https://api-docs.deepseek.com/api/create-chat-completion/#request
  return requestToolReply(messages, signal, {
    tools: options?.reportOnly ? agentTools.filter(t => t.function.name === 'submit_report') : agentTools,
    ...(options?.reportOnly ? { toolChoice: { type: 'function' as const, function: { name: 'submit_report' } } } : {}),
    maxTokens,
  });
};

export async function requestToolReply(messages: CompletionMessage[], signal: AbortSignal,
  options: NonNullable<Parameters<typeof requestDeepSeekCompletion>[3]>, onArguments?: (delta: string) => void) {
  const response = await requestDeepSeekCompletion(messages, signal, true, options);
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
    await response.body?.cancel(); throw new Error('模型没有返回 SSE 数据流');
  }
  const reader = response.body.getReader();
  const parser = createAgentModelParser(onArguments && options.toolChoice
    ? { name: options.toolChoice.function.name, write: onArguments } : undefined);
  try {
    while (true) { signal.throwIfAborted(); const part = await reader.read(); signal.throwIfAborted(); if (part.done) break; parser.push(part.value); }
    signal.throwIfAborted(); return parser.finish();
  } finally { try { await reader.cancel(); } catch { /* 已取消 */ } reader.releaseLock(); }
}
