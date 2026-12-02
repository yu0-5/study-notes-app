import { z } from 'zod';
import { pointCount, reportInputSchema, type StudyReport } from '../../shared/agent.js';
import { type Corpus, ToolError } from './corpus.js';

const limited = (max: number) => z.string().min(1).refine(s => s.trim() && pointCount(s) <= max);
const schemas = {
  list_documents: z.object({}).strict(),
  get_document_outline: z.object({ documentId: limited(200), cursor: z.number().int().nonnegative().default(0) }).strict(),
  read_section: z.object({ sectionId: limited(220), cursor: z.number().int().nonnegative().default(0) }).strict(),
  search_documents: z.object({ query: limited(200), documentIds: z.array(limited(200)).min(1).max(5).optional(), topK: z.number().int().min(1).max(5).default(5) }).strict(),
  read_passage: z.object({ chunkId: limited(220), neighborCount: z.number().int().min(0).max(1).default(0) }).strict(),
  submit_report: reportInputSchema,
};
const descriptions: Record<keyof typeof schemas, string> = {
  list_documents: '查看本次可读取的资料目录。只含标题和 ID，不含全文。',
  get_document_outline: '分页查看资料的 ATX 标题目录、层级、章节 ID 与行号。整体导学先看目录；nextCursor 非空表示还有目录。目录不是已读证据，不可引用。TXT 没有 Markdown 标题时返回全文章节。',
  read_section: '按 sectionId 分页读取该章节自身正文，不自动读取子章节。返回 passages 中的真实原文与 evidenceId，nextCursor 表示还有正文。code 标记代码，partialCode 表示代码不完整，不应猜测缺失内容。引用 quote 必须是返回原文连续子串。',
  search_documents: '按关键词搜索本次资料。可换用同义词或英文术语。摘要不能直接引用，须 read_passage 获取 evidenceId。',
  read_passage: '读取搜索得到的 chunkId 和可选邻段。返回真实原文与 evidenceId，引用 quote 必须是原文连续子串。',
  submit_report: '完成学习任务。提交中文 Markdown 章节、原文依据或 AI 补充标记、真实引用和资料不足说明。只有校验通过才结束。',
};
export const agentTools = Object.entries(schemas).map(([name, schema]) => ({ type: 'function' as const,
  function: { name, description: descriptions[name as keyof typeof schemas], parameters: z.toJSONSchema(schema, { io: 'input' }) } }));

export function executeTool(corpus: Corpus, name: string, raw: string): { result: unknown; report?: StudyReport } {
  if (!(name in schemas) || !Object.hasOwn(schemas, name)) throw new ToolError('UNKNOWN_TOOL', '未知工具');
  if (raw.length > 60000) throw new ToolError('INVALID_ARGUMENTS', '工具参数过长');
  let json: unknown;
  try { json = JSON.parse(raw); } catch { throw new ToolError('INVALID_ARGUMENTS', '工具参数必须是完整 JSON'); }
  const parsed = schemas[name as keyof typeof schemas].safeParse(json);
  if (!parsed.success) throw new ToolError('INVALID_ARGUMENTS', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 800));
  if (name === 'list_documents') return { result: corpus.list() };
  if (name === 'get_document_outline') {
    const input = schemas.get_document_outline.parse(json);
    return { result: corpus.outline(input.documentId, input.cursor) };
  }
  if (name === 'read_section') {
    const input = schemas.read_section.parse(json);
    return { result: corpus.section(input.sectionId, input.cursor) };
  }
  if (name === 'search_documents') {
    const input = schemas.search_documents.parse(json);
    return { result: corpus.search(input.query, input.documentIds, input.topK) };
  }
  if (name === 'read_passage') {
    const input = schemas.read_passage.parse(json);
    return { result: corpus.passage(input.chunkId, input.neighborCount) };
  }
  const input = reportInputSchema.parse(json);
  const report: StudyReport = { ...input, sections: input.sections.map(s => ({ ...s, citations: s.citations.map(c => {
    const evidence = corpus.read.get(c.evidenceId);
    if (!evidence) throw new ToolError('INVALID_CITATION', '引用必须来自本次 read_passage 或 read_section 已读取的 evidenceId');
    const doc = corpus.documents.find(d => d.id === evidence.documentId)!;
    if (doc.normalizedContent.slice(evidence.start, evidence.end) !== evidence.text || !evidence.text.includes(c.quote)) {
      throw new ToolError('INVALID_CITATION', '引用与原文不一致，请使用原文中的连续文字');
    }
    return { ...c, evidence };
  }) })) };
  return { result: { accepted: true }, report };
}
