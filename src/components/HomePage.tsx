import type { DocumentImporter, StudyDocument } from '../types/document';
import { LearningRequestComposer } from './LearningRequestComposer';
import { useEffect, useState } from 'react';
import { jsonRequest } from '../services/apiClient';

type Unfinished = { id: string; documentId: string; title: string };

function LastLesson({ documents, onOpen }: {
  documents: StudyDocument[]; onOpen: (item: Unfinished) => void;
}) {
  const [recent, setRecent] = useState<Unfinished | null>(null);
  useEffect(() => {
    let active = true;
    void jsonRequest<{ item: Unfinished | null }>('/api/history/unfinished').then(({ item }) => {
      if (active) setRecent(item);
    }).catch(() => { /* 首页仍可使用，学习历史页提供重试。 */ });
    return () => { active = false; };
  }, []);
  if (!recent || !documents.some(doc => doc.id === recent.documentId)) return null;
  return <button type="button" className="home-continue" onClick={() => onOpen(recent)}>
    <span>上次课堂</span><strong>{recent.title}</strong><span>继续学习 →</span>
  </button>;
}

type HomePageProps = {
  mode: 'ai' | 'lesson';
  onMode: (mode: 'ai' | 'lesson') => void;
  onSearch?: () => void;
  onResume?: () => void;
  onReopen?: (item: Unfinished) => void;
  documents: StudyDocument[];
  document: StudyDocument | undefined;
  request: string;
  onRequestChange: (value: string) => void;
  disabled: boolean;
  message: string;
  onImport: DocumentImporter;
  onStart: () => void;
  onOpenDocument: (id: string) => void;
  onLoadDemo?: () => void;
};

export function HomePage({
  documents, document, mode, onMode, onSearch, onResume, request, onRequestChange, disabled, message, onImport, onStart, onOpenDocument,
  onLoadDemo, onReopen,
}: HomePageProps) {
  return (
    <main className="home-page">
      <div className="home-content">
        <header className="home-intro">
          <h1>今天想弄懂什么？</h1>
          <p>上传讲义或打开最近的资料，从一个问题开始。</p>
        </header>
        <section className="home-upload" aria-label="导入学习资料">
          <div className="study-modes" role="group" aria-label="学习方式">
            <button type="button" aria-pressed={mode === 'ai'} onClick={() => onMode('ai')}>快速解答</button>
            <button type="button" aria-pressed={mode === 'lesson'} onClick={() => onMode('lesson')}>互动讲解</button>
          </div>
          <LearningRequestComposer home showSuggestions={false} value={request} onChange={onRequestChange}
            disabled={disabled} onImport={onImport} onSubmit={onStart}
            submitDisabled={!document || !request.trim()} attachmentTitle={document?.title} actionLabel={mode === 'ai' ? '开始解答' : '进入课堂'} />
          {message && <p role="status" className="home-feedback">{message}</p>}
          <div className="home-shortcuts">
            <span>{mode === 'ai' ? '获取文字解答，点击引用核对原文' : '分步看板书，随时打断讲解或追问'}</span>
            {onSearch && <button type="button" onClick={onSearch}>检索原文</button>}
          </div>
          {onResume && <button type="button" className="home-continue" onClick={onResume}>
            <span>继续课堂</span><strong>{document?.title}</strong><span>返回讲解 →</span>
          </button>}
          {!onResume && onReopen && <LastLesson documents={documents} onOpen={onReopen} />}
          {onLoadDemo && <button type="button" className="home-continue" onClick={onLoadDemo} disabled={disabled}>
            <span>离线演示</span><strong>载入会计原理讲义</strong><span>不调用真实模型 →</span>
          </button>}
        </section>
        <section className="home-library" aria-label="已有资料">
          <div className="home-library-heading"><h2>最近资料</h2><span>{documents.length} 份资料</span></div>
          {documents.length === 0 ? <p className="home-empty">还没有资料，点击 ＋ 上传第一份学习材料。</p> : (
            <div className="home-documents">
              {documents.map((document) => (
                <button className="home-document" key={document.id} type="button" aria-label={document.title}
                  onClick={() => onOpenDocument(document.id)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H6v18h12V7zM14 3v5h5M9 12h6M9 16h6" /></svg>
                  <span>{document.title}</span><span className="home-document-type">{document.format === 'markdown' ? 'Markdown' : document.format === 'pdf' ? 'PDF' : 'TXT'}</span>
                  <span aria-hidden="true">↗</span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
