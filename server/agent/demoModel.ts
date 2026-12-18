import type { CompletionMessage } from '../services/deepSeekClient.js';
import type { AgentModel } from './modelAdapter.js';

// 仅供 DEMO_MODE 本地演示使用：不调用真实模型，但完整走 runAgent、工具执行、SSE 和前端状态机。
// 通过解析 runAgent 追加的 tool 消息，复现“列资料 → 看目录 → 读原文 → 提交带引用报告”的真实工具轨迹。
function toolResults(messages: CompletionMessage[]): { id: string; result: unknown }[] {
  return messages.flatMap(message => {
    if (message.role !== 'tool') return [];
    try { return [{ id: message.tool_call_id, result: JSON.parse(message.content) as unknown }]; }
    catch { return []; }
  });
}

function findEvidence(messages: CompletionMessage[]): { evidenceId: string; quote: string } | undefined {
  for (const { result } of toolResults(messages).reverse()) {
    const passages = Array.isArray(result) ? result : (result as { passages?: unknown[] })?.passages;
    if (!Array.isArray(passages)) continue;
    for (const passage of passages) {
      if (typeof passage !== 'object' || passage === null) continue;
      const p = passage as Record<string, unknown>;
      if (typeof p.evidenceId !== 'string' || typeof p.text !== 'string') continue;
      const quote = p.text.split(/[\n。]/).find(line => line.trim().length >= 8)?.trim();
      if (!quote) continue;
      return { evidenceId: p.evidenceId, quote: Array.from(quote).slice(0, 120).join('') };
    }
  }
  return undefined;
}

export const demoAgentModel: AgentModel = async (messages, signal) => {
  signal.throwIfAborted();
  // 让演示过程能在前端看到逐步推进，而不是瞬间结束。
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 400);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
  signal.throwIfAborted();
  const results = toolResults(messages);
  const call = (name: string, args: unknown) => ({
    id: `demo-${results.length}-${name}`,
    type: 'function' as const,
    function: { name, arguments: JSON.stringify(args) },
  });
  const reply = (content: string, toolCalls: ReturnType<typeof call>[]) => ({
    model: 'demo-offline', content, outputTokens: 48, toolCalls,
  });

  const list = results.find(r => Array.isArray(r.result))?.result as { id: string; title: string }[] | undefined;
  if (!list) {
    return reply('先查看本次选定的资料。', [call('list_documents', {})]);
  }
  const first = list[0];
  if (!first) throw new Error('演示资料为空');

  const outline = results.find(r => (r.result as { items?: unknown[] })?.items)?.result as
    { items: { sectionId: string; title: string }[] } | undefined;
  if (!outline) {
    return reply('查看第一份资料的章节目录。', [call('get_document_outline', { documentId: first.id })]);
  }
  const section = outline.items[0];
  if (!section) throw new Error('演示资料没有可读取的章节');

  const evidence = findEvidence(messages);
  if (!evidence) {
    return reply('读取章节正文，获取可引用的原文。', [call('read_section', { sectionId: section.sectionId, cursor: 0 })]);
  }

  const report = {
    title: '演示讲解（未调用真实模型）',
    sections: [{
      id: 's1',
      title: '依据原文的演示章节',
      markdown: [
        '这是由内置演示数据生成的讲解，用于离线展示完整研读流程。',
        '',
        '它经过了与线上相同的 Agent 循环、工具执行、引用校验和 SSE 推送，但**没有调用大模型**，不代表真实模型的理解质量。',
      ].join('\n'),
      basis: 'source' as const,
      citations: [{ evidenceId: evidence.evidenceId, quote: evidence.quote }],
    }, {
      id: 's2',
      title: '可以继续尝试',
      markdown: '点击上方引用可核对原文；选中文本可加入笔记，再体验笔记整理、随堂测验与闪卡复习。',
      basis: 'supplement' as const,
      citations: [],
    }],
    limitations: ['当前为免密钥演示模式，所有讲解均为预置模板；要获得真实 AI 分析，请配置 .env 后使用 npm run dev:server 启动。'],
  };

  return reply('根据读取到的原文提交演示报告。', [call('submit_report', report)]);
};
