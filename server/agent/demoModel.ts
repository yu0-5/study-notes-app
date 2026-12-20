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

function findEvidence(messages: CompletionMessage[]) {
  for (const { result } of toolResults(messages).reverse()) {
    const passages = Array.isArray(result) ? result : (result as { passages?: unknown[] })?.passages;
    if (!Array.isArray(passages)) continue;
    for (const passage of passages) {
      const quotes = passage?.quotes;
      if (!quotes || typeof quotes !== 'object') continue;
      for (const [ref, text] of Object.entries(quotes)) {
        if (typeof text === 'string' && text.trim().length >= 8) return { ref };
      }
    }
  }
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
  const section = outline.items.find(item => item.title.includes('会计的目标')) ?? outline.items[0];
  if (!section) throw new Error('演示资料没有可读取的章节');

  const evidence = findEvidence(messages);
  if (!evidence) {
    return reply('读取章节正文，获取可引用的原文。', [call('read_section', { sectionId: section.sectionId, cursor: 0 })]);
  }

  const report = {
    title: '会计如何提供决策信息｜离线研读',
    sections: [{
      id: 's1',
      title: '先理解会计的整体目标',
      markdown: [
        '会计的核心不是单纯记录收支，而是把经济活动加工成能帮助决策的信息。这个过程包含三个连续动作：**确认**哪些事项进入核算，**计量**它们应以多少金额记录，再把结果**传递**给需要作出判断的人。',
        '',
        '因此，阅读一份会计资料时，可以始终追问：发生了什么经济事项？金额如何确定？最终信息提供给谁、用于什么判断？',
      ].join('\n'),
      basis: 'source' as const,
      citations: [evidence],
    }, {
      id: 's2',
      title: '用购入设备检查理解',
      markdown: '以企业购入设备为例：先判断支出是否形成资产，这是确认；再确定设备的入账成本，这是计量；最后通过资产负债表和附注呈现，这是传递。你可以回到原文核对定义，再把这三个步骤整理成笔记或闪卡。',
      basis: 'supplement' as const,
      citations: [],
    }],
    limitations: ['本报告由离线演示内容生成，未调用真实模型，仅用于体验研读、引用和回看原文。'],
  };

  return reply('根据读取到的原文提交演示报告。', [call('submit_report', report)]);
};
