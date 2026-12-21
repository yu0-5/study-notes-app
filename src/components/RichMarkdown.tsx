import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

import { memo } from 'react';
import Markdown from 'react-markdown';

type MarkdownPreviewProps = {
  content: string;
  inline?: boolean;
};

const RichMarkdown = memo(function MarkdownPreview({
  content, inline,
}: MarkdownPreviewProps) {
  const Wrapper = inline ? 'span' : 'div';
  return (
    <Wrapper className="markdown-preview">
      <Markdown components={inline ? { p: 'span' } : undefined} remarkPlugins={[remarkMath, remarkGfm]} rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 500, maxSize: 12, errorColor: '#a13e38' }]]} skipHtml disallowedElements={['img']}>{content}</Markdown>
    </Wrapper>
  );
});


export default RichMarkdown;
