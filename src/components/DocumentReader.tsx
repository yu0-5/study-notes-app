import { PdfReader } from './PdfReader';
import type { PdfUpdate } from '../utils/pdfReview';
import type { StudyDocument } from '../types/document';
import { MarkdownPreview } from './MarkdownPreview';

type DocumentReaderProps = {
  document: StudyDocument | undefined;
  original?: Blob;
  onUpdate?: (id: string, update: PdfUpdate) => void;
  loadingMessage?: string;
  page: number;
  onPage: (page: number) => void;
  onBack?: () => void;
};

export function DocumentReader({ document, original, page, onPage, onBack, onUpdate, loadingMessage }: DocumentReaderProps) {
  if (document?.format === 'pdf') {
    return <PdfReader key={document.id} document={document} original={original} onUpdate={onUpdate} loadingMessage={loadingMessage}
      page={page} onPage={onPage} onBack={onBack} />;
  }
  return (
    <main className="workspace-column">
        <h2 className = "column-title">资料阅读</h2>

        <div className="panel reader">
            <h3>{document ? document.title : '请选择资料'}</h3>
            {!document ? (
                <p>点击左侧资料查看正文</p>
            ) : document.format === 'markdown' ? (
                <div data-note-selectable><MarkdownPreview content={document.content} /></div>
            ) : (
                <p className='reader-content' data-note-selectable>
                    {document.content}
                    </p>  
            )}
        </div>  
    </main>)
}
