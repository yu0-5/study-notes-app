import { lazy, memo, Suspense } from 'react';
import Markdown from 'react-markdown';
import '../styles/material.css';

const RichMarkdown = lazy(() => import('./RichMarkdown'));

export const MarkdownPreview = memo(function MarkdownPreview({ content, inline = false }: { content: string; inline?: boolean }) {
  if (inline) return /[$|]/.test(content)
    ? <Suspense fallback={<span>排版中…</span>}><RichMarkdown inline content={content} /></Suspense>
    : <>{content}</>;
  const plain = <div className="markdown-preview"><Markdown skipHtml disallowedElements={['img']}>{content}</Markdown></div>;
  return /[$|]/.test(content)
    ? <Suspense fallback={<span role="status">排版中…</span>}><RichMarkdown content={content} /></Suspense>
    : plain;
});
