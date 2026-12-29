import { useState } from 'react';
import type { Workspace } from '../../hooks/useWorkspace';
import type { KnowledgeHit } from '../../../shared/knowledge';
import { Answer, Passage, type OpenSource } from './KnowledgeResults';
import { sourceMark, useKnowledge } from './useKnowledge';
import './knowledge.css';

type Library = Pick<Workspace, 'documents' | 'revision' | 'saveConflict' | 'hasUnsavedChanges' |
  'isSaving' | 'isReadingFile' | 'saveNotes' | 'appendNote' | 'saveMessage'>;

function Scope({ documents, selected, restrict }: {
  documents: Library['documents']; selected?: string[]; restrict: (scope?: string[]) => void;
}) {
  const [filter, setFilter] = useState('');
  const titles = documents.filter(d => d.title.toLowerCase().includes(filter.trim().toLowerCase()));
  const included = new Set(selected ?? documents.map(d => d.id));
  return <section className="knowledge-scope" aria-label="检索范围">
    <header>
      <h2>检索范围</h2>
      <span>已选 {included.size} / {documents.length} 份</span>
      <button type="button" disabled={!selected} onClick={() => restrict()}>全选</button>
      <button type="button" disabled={!included.size} onClick={() => restrict([])}>清空</button>
    </header>
    {documents.length > 8 && <input type="search" placeholder="筛选资料名称" aria-label="筛选资料名称"
      value={filter} onChange={event => setFilter(event.target.value)} />}
    <div>
      {titles.map(doc => <label key={doc.id}>
        <input type="checkbox" checked={included.has(doc.id)} aria-label={doc.title} onChange={event => {
          if (event.target.checked) included.add(doc.id);
          else included.delete(doc.id);
          restrict([...included]);
        }} />
        <span>{doc.title}</span>
        <small>{!doc.content.trim() ? '暂无正文' : doc.format === 'pdf' ? 'PDF' : doc.format === 'markdown' ? 'MD' : 'TXT'}</small>
      </label>)}
      {!titles.length && <p>未找到该名称的资料。</p>}
    </div>
    {!included.size && <p role="status">请至少选择一份资料。</p>}
  </section>;
}

export default function KnowledgePage({ workspace, modelBusy, onLibrary, onOpen, seed, onExplain }: {
  seed?: { query: string };
  onExplain?: (hit: KnowledgeHit, query: string, mark: ReturnType<typeof sourceMark>) => void;
  workspace: Library; modelBusy: boolean; onLibrary: () => void; onOpen: OpenSource;
}) {
  const { documents, isReadingFile, isSaving, saveConflict, hasUnsavedChanges } = workspace;
  const { query, selected, chosen, result, answer, pending, error, maxSources, cancel, search, ask, edit, restrict, toggle } =
    useKnowledge(documents, workspace.revision, seed?.query);
  const [editingScope, setEditingScope] = useState(false);
  const count = selected?.length ?? documents.length;
  const waiting = isSaving || isReadingFile || hasUnsavedChanges || !!saveConflict;
  const related = new Map<string, KnowledgeHit>();
  for (const hit of result?.hits ?? []) if (!related.has(hit.documentId)) related.set(hit.documentId, hit);
  function locate(hit: KnowledgeHit, quote?: string) {
    const doc = documents.find(d => d.id === hit.documentId);
    if (doc) onOpen(doc.id, sourceMark(doc, hit, quote));
  }

  return <main className="knowledge-page">
    <div className="knowledge-body">
      <header className="knowledge-top">
        <div>
          <h1>检索原文</h1>
          <p>在已同步资料中查找出处，勾选原文快速解答，或挑一段听讲解。</p>
        </div>
        <button onClick={onLibrary}>返回资料</button>
      </header>

      {waiting && <div className="knowledge-message" role="status">
        {saveConflict || (isReadingFile ? '正在读取资料…' : isSaving ? '正在同步…' : workspace.saveMessage || '同步后即可检索最新资料。')}
        {!saveConflict && !isReadingFile && !isSaving && <button onClick={() => void workspace.saveNotes()}>立即同步</button>}
      </div>}

      {!documents.length ? <section className="knowledge-empty">
        <h2>还没有可检索的资料</h2>
        <p>导入 PDF、Markdown 或 TXT，完成同步后即可检索。</p>
        <button className="knowledge-primary" onClick={onLibrary}>去导入资料</button>
      </section> : <>
        <form role="search" onSubmit={event => {
          event.preventDefault();
          if (waiting || pending) return;
          setEditingScope(false);
          search();
        }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" /></svg>
          <input type="search" value={query} maxLength={300} aria-label="检索问题" placeholder="输入问题或关键词" required
            onChange={event => edit(event.target.value)} />
          {pending ? <button key="cancel" type="button" onClick={cancel}>取消</button> :
            <button key="submit" type="submit" className="knowledge-primary"
              disabled={waiting || !query.trim() || !count}>检索</button>}
        </form>
        <div className="knowledge-meta">
          <span>{result ? '已检索 ' + result.documents + ' 份资料中的 ' + result.chunks + ' 个片段' : '默认在 StudyNotes 服务端检索，不调用外部模型'}</span>
          {result && <button aria-expanded={editingScope} onClick={() => setEditingScope(!editingScope)}>调整范围</button>}
        </div>

        {error && <p role="alert">{error}</p>}
        {pending && <p role="status">{{ local: '正在检索原文…', dense: '正在计算语义相似度…', answer: '正在根据所选片段回答…' }[pending]}</p>}
        {(!result || editingScope) && <Scope documents={documents} selected={selected} restrict={restrict} />}
        {result && <>
          {result.warning && <p className="knowledge-message" role="status">{result.warning}</p>}
          {result.denseAvailable && !result.denseUsed && <div className="knowledge-meta">
            <span>语义增强会将问题和所选范围内尚未向量化的原文发送至向量服务。</span>
            <button disabled={waiting || !!pending || modelBusy} onClick={() => search(true)}>语义增强</button>
          </div>}
          {!result.hits.length ? <section className="knowledge-empty">
            <h2>未找到相关原文</h2>
            <p>{result.chunks ? '试试更短的关键词，或扩大检索范围。' : '所选资料没有可检索的正文。扫描版 PDF 请先识别并确认文字。'}</p>
          </section> : <div className="knowledge-grid">
            <section className="knowledge-passages">
              <h2>{result.denseUsed ? '语义增强结果' : '相关原文'} <small>{result.hits.length} 个片段</small></h2>
              <div className="knowledge-related">
                <span>关联资料</span>
                {[...related.values()].map(hit => <button key={hit.documentId} title="打开相关原文" onClick={() => locate(hit)}>{hit.title}</button>)}
              </div>
              {result.hits.map((hit, index) => <Passage key={hit.id} hit={hit} index={index + 1}
                chosen={chosen.includes(hit.id)} disabled={!!pending || (!chosen.includes(hit.id) && chosen.length >= maxSources)}
                onToggle={() => toggle(hit.id)} onLocate={locate}
                onExplain={onExplain && !waiting && !pending ? () => {
                  const doc = documents.find(d => d.id === hit.documentId);
                  if (doc) onExplain(hit, query.trim(), sourceMark(doc, hit));
                } : undefined} />)}
            </section>
            <aside className="knowledge-answer" aria-label="资料问答">
              <h2>快速解答</h2>
              <p>已选 {chosen.length} / {maxSources} 个片段</p>
              {result.answerMode === 'off' ? <p>尚未配置问答模型，可以继续检索和查看原文。</p> : <>
                {result.answerMode === 'demo'
                  ? <p>离线演示将摘录所选原文，不调用外部模型。</p>
                  : !answer && <p>点击回答后，仅将问题和勾选的原文片段发送给模型。</p>}
                {pending === 'answer' ? <button onClick={cancel}>取消回答</button> : !answer && <button className="knowledge-primary"
                  disabled={!!pending || waiting || !chosen.length || modelBusy} onClick={ask}>根据所选片段回答</button>}
                {modelBusy && !answer && <p>请等待其他学习任务完成。</p>}
                {answer && <Answer question={query.trim()} points={answer} onOpen={onOpen} onLocate={locate}
                  onAppend={workspace.appendNote} disabled={waiting} />}
              </>}
            </aside>
          </div>}
        </>}
      </>}
    </div>
  </main>;
}
