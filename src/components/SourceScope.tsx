import type { Ref } from 'react';
import type { LearningAgent } from '../hooks/useAgentRun';
import type { StudyDocument } from '../types/document';

export function SourceScope({ agent, document, documents, disabled, scopeRef }: {
  agent: LearningAgent; document?: StudyDocument; documents: StudyDocument[]; disabled: boolean;
  scopeRef?: Ref<HTMLDetailsElement>;
}) {
  const singlePdf = agent.scope.length === 1 && agent.scope[0].format === 'pdf' ? agent.scope[0] : undefined;
  const range = singlePdf && agent.ranges?.[singlePdf.id];
  const pageLabel = range && singlePdf.firstPage
    ? '第 ' + (range.from === range.to ? range.from : range.from + '–' + range.to) + ' 页'
    : '选择页码';
  return (
    <details className="agent-scope" ref={scopeRef}><summary>本次研读 · {agent.scope.length} 份资料
      {agent.scope.some(d => d.format === 'pdf') && <span> · {pageLabel}</span>}</summary>
      <fieldset disabled={disabled || agent.isReplying}><legend>选择一起研读的资料</legend>{documents.map(d => <label key={d.id}>
        <input type="checkbox" checked={agent.scope.some(s => s.id === d.id)} disabled={d.id === document?.id}
          onChange={() => agent.toggleDocument(d.id)} />{d.title}{d.id === document?.id ? '（当前资料）' : ''}
      </label>)}
      {agent.scope.map(d => {
        if (!d.pageCount) return null;
        const range = agent.ranges?.[d.id] ?? { from: 1, to: d.pageCount };
        return <div key={d.id} className="pdf-scope">
          <span>{d.title} · 共 {d.pageCount} 页</span>
          <label>起始页<input type="number" min={1} max={d.pageCount} value={range.from || ''}
            onChange={e => agent.setRange(d.id, { ...range, from: Number(e.target.value) })} /></label>
          <label>结束页<input type="number" min={1} max={d.pageCount} value={range.to || ''}
            onChange={e => agent.setRange(d.id, { ...range, to: Number(e.target.value) })} /></label>
        </div>;
      })}</fieldset><p>解答与讲解共用所选资料和页码。</p>
    </details>
  );
}
