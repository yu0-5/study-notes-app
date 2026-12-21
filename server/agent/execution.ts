import type { AgentRunRequest, StudyReport } from '../../shared/agent.js';
import { studyPlan, type StudyPlan, type StudyProgress } from '../../shared/studyPlan.js';
import type { Corpus } from './corpus.js';
import { ToolError } from './corpus.js';

export function planExecution(input: AgentRunRequest, corpus: Corpus) {
  const profile = studyPlan(input);
  const chunks = corpus.chunks;
  // Groups partition a deep read. Touching a group only means a passage was sampled.
  const groups = profile.kind === 'compare'
    ? input.documents.map(d => ({ label: '读取《' + Array.from(d.title).slice(0, 60).join('') + '》的相关段落',
        items: chunks.filter(c => c.documentId === d.id) }))
    : profile.kind === 'deep' ? Array.from({ length: Math.min(3, chunks.length) }, (_, i) => {
      const size = Math.min(3, chunks.length);
      const items = chunks.slice(Math.floor(i * chunks.length / size), Math.floor((i + 1) * chunks.length / size));
      const place = (c: typeof chunks[number]) => c.page ? '第 ' + c.page + ' 页' : '第 ' + c.lineStart + ' 行';
      return { label: '抽读' + place(items[0]) + (items.length > 1 ? '至' + place(items.at(-1)!) : '') + '附近的要点', items };
    }) : [{ label: profile.kind === 'lookup' ? '定位问题指定的原句' : '查找概念和上下文', items: chunks }];
  const plan: StudyPlan = { ...profile, tasks: [...groups.map(g => g.label),
    profile.kind === 'compare' ? '对照各资料并核对引用' : '整理回答并核对引用'] };
  function completed() {
    const evidence = [...corpus.read.values()];
    return groups.flatMap((g, i) => g.items.some(c => evidence.some(e =>
      e.documentId === c.documentId && e.start < c.end && e.end > c.start)) ? [i] : []);
  }
  function pending() {
    const done = completed();
    return groups.flatMap((g, i) => done.includes(i) ? [] : [{ task: g.label, documentId: g.items[0]?.documentId,
      ...(profile.kind === 'deep' ? { sampleChunkId: g.items[0]?.chunkId } : {}) }]);
  }
  const seen = new Set<string>();
  let stale = 0;
  let previousReads = 0;
  // Deterministic reflection. Only actual reads are evidence; search hits count as leads once.
  function reflect(round: number, leads: string[], submitted: boolean, ready: boolean, mustFinish: boolean): StudyProgress {
    const progress = completed();
    const fresh = leads.some(id => !seen.has(id));
    leads.forEach(id => seen.add(id));
    stale = fresh || corpus.read.size > previousReads ? 0 : stale + 1;
    previousReads = corpus.read.size;
    const documents = new Set([...corpus.read.values()].map(e => e.documentId)).size;
    const update = (decision: StudyProgress['decision'], message: string) => ({
      decision, message, round, passages: corpus.read.size, documents, completed: progress,
    });
    if (ready) { progress.push(groups.length); return update('done', '回答已通过格式与引用核对'); }
    if (submitted) return update('repair', '按校验反馈修正回答和引用');
    if (mustFinish || stale >= 2) return update('finish', stale >= 2
      ? '连续两轮没有新线索，按已读内容收尾并说明缺口' : '保留提交时间，按已读内容收尾并说明缺口');
    if (stale) return update('switch', '没有新线索，换用短关键词、章节目录或尚未读取的片段');
    const remaining = pending();
    if (!remaining.length) return update('review', '已取得各项原文样本，足以回答就立即提交，缺少必要事实才补读');
    return update(corpus.read.size || leads.length ? 'read' : 'locate', remaining[0].task);
  }
  function checkScope(hasLimitations: boolean) {
    if (groups.length > 1 && pending().length && !hasLimitations)
      throw new ToolError('INCOMPLETE_SCOPE', '尚有计划中的内容未读取，请补读或在 limitations 中明确说明未覆盖的范围。');
  }
  let partial: StudyReport | undefined;
  return { plan, pending, reflect, checkScope, saved: () => partial, save: (report: StudyReport) => {
    if (!partial || report.sections.length >= partial.sections.length) partial = report;
  } };
}

export function preservedPassages(corpus: Corpus, partial?: StudyReport) {
  const reads = [...corpus.read.values()].reverse();
  const perDocument = new Map<string, typeof reads[number]>();
  for (const entry of reads) if (!perDocument.has(entry.documentId)) perDocument.set(entry.documentId, entry);
  const cited = partial?.sections.flatMap(s => s.citations.map(c => c.evidence)) ?? [];
  const selected = new Map<string, typeof reads[number]>();
  for (const e of [...cited, ...perDocument.values(), ...reads]) {
    selected.set(e.chunkId, e);
    if (selected.size >= 5) break;
  }
  return [...selected.values()];
}
