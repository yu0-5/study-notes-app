import { memo } from 'react';
import Markdown from 'react-markdown';

type MarkdownPreviewProps = {
  content: string;
};

export const MarkdownPreview = memo(function MarkdownPreview({
  content,
}: MarkdownPreviewProps) {
  return (
    <div className="markdown-preview">
      <Markdown skipHtml disallowedElements={['img']}>{content}</Markdown>
    </div>
  );
});

