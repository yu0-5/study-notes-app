import { useEffect, useMemo, useRef } from 'react';
import { pageBlocks } from '../../shared/blocks';
import { MaterialBlocks } from './MaterialBlocks';
import type { StudyActions, Mark } from './MaterialBlocks';
import { PdfReader } from './PdfReader';
import type { PdfUpdate } from '../utils/pdfReview';
import type { StudyDocument } from '../types/document';
import { MarkdownPreview } from './MarkdownPreview';

type DocumentReaderProps = {
  document: StudyDocument | undefined;
  original?: Blob;
  onUpdate?: (id: string, update: PdfUpdate) => void;
  loadingMessage?: string;
  mark?: Mark; actions?: StudyActions;
  page: number;
  onPage: (page: number) => void;
  onBack?: () => void;
};

export function DocumentReader({ document, original, page, onPage, onBack, onUpdate, loadingMessage, mark, actions }: DocumentReaderProps) {
  const markdown = document?.format === 'markdown' ? document.content : '';
  const blocks = useMemo(() => pageBlocks(markdown.replace(/\r\n?/g, '\n'), 1), [markdown]);
  const highlighted = useRef<HTMLElement>(null);
  const text = mark && document?.format === 'text' ? document.content.replace(/\r\n?/g, '\n') : '';
  useEffect(() => {
    if (mark) highlighted.current?.scrollIntoView?.({ block: 'center' });
  }, [mark]);
  if (document?.format === 'pdf') {
    return <PdfReader key={document.id} document={document} original={original} onUpdate={onUpdate} loadingMessage={loadingMessage}
      page={page} actions={actions} mark={mark} onPage={onPage} onBack={onBack} />;
  }
  return (
    <main className="workspace-column">
        <h2 className = "column-title">资料阅读</h2>

        <div className="panel reader">
            <h3>{document ? document.title : '请选择资料'}</h3>
            {!document ? (
                <p>点击左侧资料查看正文</p>
            ) : document.format === 'markdown' ? (
                <div data-note-selectable>{mark || blocks.some(b => b.type === 'formula' || b.type === 'table')
                  ? <MaterialBlocks markdown blocks={blocks} actions={actions} mark={mark} />
                  : <MarkdownPreview content={document.content} />}</div>
            ) : (
                <p className='reader-content' data-note-selectable>
                    {mark ? <>{text.slice(0, mark.offset)}<mark ref={highlighted}>
                      {text.slice(mark.offset, mark.offset + mark.length)}
                    </mark>{text.slice(mark.offset + mark.length)}</> : document.content}
                    </p>  
            )}
        </div>  
    </main>)
}
