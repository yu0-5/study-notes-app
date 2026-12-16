import type { DocumentImporter, StudyDocument } from '../types/document';
import { LearningRequestComposer } from './LearningRequestComposer';

type HomePageProps = {
  documents: StudyDocument[];
  document: StudyDocument | undefined;
  request: string;
  onRequestChange: (value: string) => void;
  disabled: boolean;
  message: string;
  onImport: DocumentImporter;
  onStart: () => void;
  onOpenDocument: (id: string) => void;
};

export function HomePage({
  documents, document, request, onRequestChange, disabled, message, onImport, onStart, onOpenDocument,
}: HomePageProps) {
  return (
    <main className="home-page">
      <div className="home-content">
        <header className="home-intro">
          <h1>今天想学点什么？</h1>
          <p>上传 PDF、TXT 或 Markdown，告诉我你想学什么</p>
        </header>
        <section className="home-upload" aria-label="导入学习资料">
          <LearningRequestComposer home value={request} onChange={onRequestChange}
            disabled={disabled} onImport={onImport} onSubmit={onStart}
            submitDisabled={!document || !request.trim()} attachmentTitle={document?.title} actionLabel="开始研读" />
          {message && <p role="status" className="home-feedback">{message}</p>}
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
