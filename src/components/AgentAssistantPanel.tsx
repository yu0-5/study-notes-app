import { StudyProgress, SavedPassages } from './StudyProgress';
import { coverageWarning } from '../utils/agentInput';
import { useId, useRef, useState } from 'react';
import type { DocumentImporter, StudyDocument } from '../types/document';
import type { LearningAgent, AgentRecord } from '../hooks/useAgentRun';
import type { Evidence } from '../../shared/agent';
import { MarkdownPreview } from './MarkdownPreview';
import { AssistantWelcome } from './AssistantWelcome';
import { SourceScope } from './SourceScope';
import { LearningRequestComposer } from './LearningRequestComposer';
import { useChatScroll } from '../hooks/useChatScroll';

const showTrace = import.meta.env.DEV && new URLSearchParams(location.search).get('debug') === '1';

function RunSteps({ record }: { record: AgentRecord }) {
  const steps = record.events.flatMap(e => {
    const d = e.data;
    return d.type === 'model_started' || d.type === 'tool_started' ? [d.payload] : [];
  });
  if (!steps.length) return record.status === 'running' ? <p role="status">正在准备资料……</p> : null;
  return <details className="agent-steps"><summary>执行步骤 · {steps.length}</summary><ol>{steps.map(step => {
    const result = record.events.find(e => (e.data.type === 'model_finished' || e.data.type === 'tool_finished' || e.data.type === 'tool_failed') && e.data.payload.stepId === step.stepId)?.data;
    return <li key={step.stepId}>{step.label}<span>{result?.type === 'tool_failed' ? (record.status === 'running' ? '未成功，调整中' : '未通过') : result ? '完成' : record.status === 'running' ? '进行中' : '已结束'}</span>
      {result?.type === 'tool_failed' && <p>{result.payload.message}</p>}</li>;
  })}</ol></details>;
}

export function AgentAssistantPanel({ document, documents, agent, disabled, active, onImport, onRunStart, onPdfCitation, onExplain, onSearch }: {
  onExplain?: (question: string) => void;
  onSearch?: (question: string) => void;
  document: StudyDocument | undefined; documents: StudyDocument[]; agent: LearningAgent;
  disabled: boolean; active: boolean; onImport: DocumentImporter;
  onRunStart: () => void;
  onPdfCitation: (id: string, page: number, evidence: Evidence, quote: string) => void;
}) {
  const [opened, setOpened] = useState<{ sourceId: string; recordId: string; sectionId: string; index: number; evidence: Evidence } | null>(null);
  const citation = opened?.sourceId === document?.id ? opened?.evidence : null;
  const citationId = useId();
  const citationTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [expandedFor, setExpandedFor] = useState<Record<string, boolean>>({});
  const expanded = expandedFor[document?.id ?? ''] ?? false;
  const scopeRef = useRef<HTMLDetailsElement>(null);
  const { viewportRef, contentRef, onScroll, showLatest, scrollToLatest, prepareForPrepend, preserveReadingPosition } = useChatScroll(document?.id ?? '', agent.records, active, expanded ? 0 : Math.max(0, agent.records.length - 10), true);
  const visible = expanded ? agent.records : agent.records.slice(-10);
  function closeCitation() {
    preserveReadingPosition();
    setOpened(null);
    citationTriggerRef.current?.focus({ preventScroll: true });
  }
  return <section className="ai-assistant-panel" aria-label="快速解答">
    <div className="agent-context-bar">
    <SourceScope agent={agent} document={document} documents={documents} disabled={disabled} scopeRef={scopeRef} />
    {agent.draft.trim() && onSearch && <button className="assistant-latest" type="button"
      onClick={() => onSearch(agent.draft)}>查找出处</button>}
    {showLatest && <button className="assistant-latest" type="button" onClick={scrollToLatest}>回到最新 ↓</button>}
    </div>
    <div className="chat-messages" aria-label="对话记录" tabIndex={0} ref={viewportRef} onScroll={onScroll}>
      <div className="chat-messages-content" ref={contentRef}>
        {agent.records.length > 10 && <button type="button" className="assistant-retry" onClick={() => { if (expanded) scrollToLatest(); else prepareForPrepend(); setExpandedFor(prev => ({ ...prev, [document?.id ?? '']: !expanded })); }}>{expanded ? '收起较早任务' : '查看更早任务'}</button>}
        {!agent.records.length && <AssistantWelcome />}
        {visible.map(record => <article className="agent-run" data-message-id={record.id} key={record.id}>
          <div className="chat-question"><strong>你</strong><p>{record.goal}</p></div>
          <StudyProgress record={record} showTrace={showTrace} />
          {showTrace && <RunSteps record={record} />}
          <SavedPassages record={record} />
          {record === agent.records.at(-1) && agent.canContinue && <button type="button" className="assistant-retry" disabled={disabled || agent.isReplying} onClick={() => { onRunStart(); void agent.continueLast(); }}>继续研读</button>}
          {record.report && (record.status === 'completed' || record.status === 'budget_exhausted') && <div className="agent-report" data-answer-start>
            <h2><MarkdownPreview inline content={record.report.title} /></h2>
            {record.report.sections.map(section => <section key={section.id}>
              <div data-note-selectable data-note-target={record.primaryDocumentId}><h3><MarkdownPreview inline content={section.title} />{section.basis === 'supplement' && <span className="agent-badge">AI 补充</span>}</h3><MarkdownPreview content={section.markdown} /></div>
              {section.citations.length > 0 && <div className="agent-citations">{section.citations.map((c, i) => {
                const isOpen = Boolean(citation && opened?.recordId === record.id && opened?.sectionId === section.id && opened?.index === i);
                return <button type="button" key={`${c.evidenceId}:${i}`} aria-expanded={isOpen} aria-controls={isOpen ? citationId : undefined} onClick={event => {
                  preserveReadingPosition();
                  citationTriggerRef.current = event.currentTarget;
                  if (!isOpen && c.evidence.page && documents.some(d => d.id === c.evidence.documentId)) {
                    onPdfCitation(c.evidence.documentId, c.evidence.page, c.evidence, c.quote);
                  }
                  setOpened(isOpen ? null : { sourceId: document?.id ?? '', recordId: record.id, sectionId: section.id, index: i, evidence: c.evidence });
                }}>
                {c.evidence.title} · 第 {c.evidence.page ? c.evidence.page + ' 页' : c.evidence.lineStart + ' 行'}
              </button>; })}</div>}
              {citation && opened?.recordId === record.id && opened.sectionId === section.id && <section id={citationId} className="agent-citation-view" aria-label="引用原文">
                <div><strong>{citation.title} · 第 {citation.page ? citation.page + ' 页' : citation.lineStart + '—' + citation.lineEnd + ' 行'}</strong><button type="button" onClick={closeCitation} aria-label="关闭引用">×</button></div>
                {!documents.some(d => d.id === citation.documentId) && <p>来源资料已删除，以下为任务时的原文。</p>}
                {citation.blockType === 'formula' || citation.blockType === 'table'
                  ? <section data-note-selectable data-note-target={record.primaryDocumentId}>
                    <MarkdownPreview content={citation.blockType === 'formula' && !citation.text.startsWith('$')
                      ? '$$\n' + citation.text + '\n$$' : citation.text} />
                    <details><summary>核对源码</summary><pre>{citation.text}</pre></details>
                  </section>
                  : <pre data-note-selectable data-note-target={record.primaryDocumentId}>{citation.text}</pre>}
                <button type="button" className="agent-citation-collapse" onClick={closeCitation}>收起原文</button>
              </section>}
            </section>)}
            {record.report.limitations.length > 0 && <details className="agent-limitations"><summary>资料边界</summary>{record.report.limitations.map((p, i) => <p key={i}>{p}</p>)}</details>}
            {record.status === 'completed' && <footer className="agent-completed">
              {onExplain && <button type="button" className="assistant-retry" disabled={disabled || agent.isReplying}
                onClick={() => onExplain(record.goal)}>分步讲解这个问题 →</button>}
              {record.model === 'demo-offline' && ' 离线演示'}
            </footer>}
          </div>}
          {record.error && <p role={record.status === 'cancelled' ? 'status' : 'alert'}>{record.error}</p>}
          {record === agent.records.at(-1) && agent.canRetry && <button type="button" className="assistant-retry" disabled={disabled || agent.isReplying} onClick={() => { onRunStart(); void agent.retryLastReply(); }}>重试这条回答</button>}
        </article>)}
      </div>
    </div>
    <div className="assistant-compose-dock">
      {agent.isReplying && <div className="assistant-reply-status"><span role="status">正在研读《{agent.replyingTo}》…</span><button type="button" onClick={agent.stop}>停止回答</button></div>}
      <LearningRequestComposer key={document?.id ?? 'empty'} value={agent.draft} onChange={agent.changeDraft} disabled={disabled}
        compact showSuggestions={agent.records.length === 0} inputDisabled={!document} onImport={onImport} onSubmit={() => { if (scopeRef.current) scopeRef.current.open = false; onRunStart(); void agent.send(); }}
        submitDisabled={!document || agent.isReplying || Boolean(agent.sourceError)} actionLabel="发送" attachmentTitle={document?.title} />
      {!agent.sourceError && coverageWarning(agent.scope) && <p className="pdf-coverage">{coverageWarning(agent.scope)}</p>}
      {agent.sourceError && <p role="alert" className="input-error">{agent.sourceError}</p>}
    </div>
  </section>;
}
