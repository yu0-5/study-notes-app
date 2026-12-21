import { regionSchema } from '../../shared/blocks.js';
import { z } from 'zod';
import { pointCount, citationInput, reportSchemaFor, type StudyReport } from '../../shared/agent.js';
import { type Corpus, ToolError } from './corpus.js';

export function resolveCitation(corpus: Corpus, citation: { evidenceId: string; quote: string }) {
  const evidence = corpus.read.get(citation.evidenceId);
  if (!evidence) throw new ToolError('INVALID_CITATION', '引用必须来自本次已读取的 evidenceId');
  const doc = corpus.documents.find(d => d.id === evidence.documentId);
  if (doc?.normalizedContent.slice(evidence.start, evidence.end) !== evidence.text || !evidence.text.includes(citation.quote)) {
    throw new ToolError('INVALID_CITATION', '引用与原文不一致，请使用原文中的连续文字');
  }
  return { ...citation, evidence };
}

const limited = (max: number) => z.string().min(1).refine(s => s.trim() && pointCount(s) <= max);
const reference = z.object({ ref: limited(32).describe('原样选择本次已读 quotes 的键，如 R1.1') }).strict();
// 对模型只暴露编号。旧的直接引文仍须走逐字校验，不能同时提供编号和改写的引文。
const submittedReport = reportSchemaFor(z.union([reference, citationInput]));
const selectBlock = z.object({ documentId: limited(200), page: z.number().int().positive().optional(),
  blockId: limited(80).optional(), cursor: z.number().int().nonnegative().default(0) }).strict();
const schemas = {
  inspect_page_region: z.object({ documentId: limited(200), page: z.number().int().positive(),
    region: regionSchema, cursor: z.number().int().nonnegative().default(0) }).strict(),
  read_page_blocks: selectBlock,
  get_formula: selectBlock,
  get_table: selectBlock,
  list_documents: z.object({}).strict(),
  get_document_outline: z.object({ documentId: limited(200), cursor: z.number().int().nonnegative().default(0) }).strict(),
  read_section: z.object({ sectionId: limited(220), cursor: z.number().int().nonnegative().default(0) }).strict(),
  search_documents: z.object({ query: limited(200), documentIds: z.array(limited(200)).min(1).max(5).optional(), topK: z.number().int().min(1).max(5).default(5) }).strict(),
  read_passage: z.object({ chunkId: limited(220), neighborCount: z.number().int().min(0).max(1).default(0) }).strict(),
  submit_report: reportSchemaFor(reference),
};
const descriptions: Record<keyof typeof schemas, string> = {
  inspect_page_region: '按 PDF 物理页和左上原点的归一化 [左,上,右,下] 查询与选区相交的已确认内容块。只返回有坐标的整块文字，不识别图片。无结果请用户在阅读器框选识别。',
  read_page_blocks: '按 documentId 和可选物理页 page 阅读已确认的结构化原文，返回块类型、批注关联和 quotes。nextCursor 非空可继续。不会发送图片。',
  get_formula: '读取资料中的公式原文与引用编号，可限定物理页、blockId 或使用 cursor 翻页。',
  get_table: '读取表格原文与引用编号。保留行列，hasMore 为真时用 nextCursor 接续，不能猜缺失行。',
  list_documents: '查看本次可读取的资料目录。只含标题和 ID，不含全文。',
  get_document_outline: '分页查看资料的 ATX 标题目录、层级、章节 ID 与行号。整体导学先看目录；nextCursor 非空表示还有目录。目录不是已读证据，不可引用。TXT 没有 Markdown 标题时返回全文章节。',
  read_section: '按 sectionId 分页读取该章节自身正文，不自动读取子章节。返回 passages，每段 quotes 按编号列出连续原文，nextCursor 表示还有正文。code 标记代码，partialCode 表示代码不完整，不应猜测缺失内容。引用时只填 quotes 中的编号。',
  search_documents: '按关键词搜索本次资料。可换用同义词或英文术语。摘要不能直接引用，须 read_passage 获取可引用的原文编号。',
  read_passage: '读取搜索得到的 chunkId 和可选邻段。每段 quotes 是编号到连续原文的映射，引用时只填编号。',
  submit_report: '完成学习任务。提交中文 Markdown 章节、原文依据或 AI 补充标记、真实引用和资料不足说明。citations 中每项只含 ref，取自已读 quotes 的键。',
};
export const agentTools = Object.entries(schemas).map(([name, schema]) => ({ type: 'function' as const,
  function: { name, description: descriptions[name as keyof typeof schemas], parameters: z.toJSONSchema(schema, { io: 'input' }) } }));

export function executeTool(corpus: Corpus, name: string, raw: string): { result: unknown; report?: StudyReport } {
  if (!(name in schemas) || !Object.hasOwn(schemas, name)) throw new ToolError('UNKNOWN_TOOL', '未知工具');
  if (raw.length > 60000) throw new ToolError('INVALID_ARGUMENTS', '工具参数过长');
  let json: unknown;
  try { json = JSON.parse(raw); } catch { throw new ToolError('INVALID_ARGUMENTS', '工具参数必须是完整 JSON'); }
  const parsed = (name === 'submit_report' ? submittedReport : schemas[name as keyof typeof schemas]).safeParse(json);
  if (!parsed.success) throw new ToolError('INVALID_ARGUMENTS', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 800));
  if (name === 'inspect_page_region' || name === 'read_page_blocks' || name === 'get_formula' || name === 'get_table') {
    const { documentId, ...options } = schemas[name].parse(json);
    const kind = name === 'get_formula' ? 'formula' : name === 'get_table' ? 'table' : undefined;
    const { entries, nextCursor } = corpus.readBlocks(documentId, { ...options, kind });
    return { result: { blocks: entries.map(({ evidence, ...rest }) => ({ ...rest, ...corpus.citations.present(evidence) })), nextCursor } };
  }
  if (name === 'list_documents') return { result: corpus.list() };
  if (name === 'get_document_outline') {
    const input = schemas.get_document_outline.parse(json);
    return { result: corpus.outline(input.documentId, input.cursor) };
  }
  if (name === 'read_section') {
    const input = schemas.read_section.parse(json);
    const section = corpus.section(input.sectionId, input.cursor);
    return { result: { ...section, passages: section.passages.map(corpus.citations.present) } };
  }
  if (name === 'search_documents') {
    const input = schemas.search_documents.parse(json);
    return { result: corpus.search(input.query, input.documentIds, input.topK) };
  }
  if (name === 'read_passage') {
    const input = schemas.read_passage.parse(json);
    return { result: corpus.passage(input.chunkId, input.neighborCount).map(corpus.citations.present) };
  }
  const input = submittedReport.parse(json);
  const report: StudyReport = { ...input, sections: input.sections.map((s, sectionIndex) => ({
    ...s, citations: s.citations.map((c, citationIndex) => {
      try {
        const source = 'ref' in c ? corpus.citations.get(c.ref) : c;
        if (!source) throw new ToolError('INVALID_CITATION', '未找到对应的已读原文编号');
        return resolveCitation(corpus, source);
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        throw new ToolError(error.code, '第 ' + (sectionIndex + 1) + ' 节第 ' + (citationIndex + 1) + ' 处引用未通过核对。' + error.message);
      }
    }),
  })) };
  return { result: { accepted: true }, report };
}

// Salvage whole source sections only. A single bad quote invalidates its entire section.
export function verifiedSections(corpus: Corpus, raw: string): StudyReport | undefined {
  const parsed = submittedReport.safeParse(JSON.parse(raw));
  if (!parsed.success) return;
  const sections = parsed.data.sections.flatMap(section => {
    if (section.basis !== 'source') return [];
    try {
      return executeTool(corpus, 'submit_report', JSON.stringify({ ...parsed.data, sections: [section] })).report!.sections;
    } catch (error) {
      if (error instanceof ToolError && error.code === 'INVALID_CITATION') return [];
      throw error;
    }
  });
  if (sections.length) return { title: '部分讲解 · 引文已核对', sections, limitations: [] };
}
