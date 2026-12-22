// @vitest-environment node
import { expect, it } from 'vitest';
import { indexDocument } from '../agent/documentIndex.js';
import { fingerprint, splitSource } from './chunks.js';

const base = { id: 'doc', format: 'markdown', title: '讲义', content: '# 标题\r\n正文\r\n## 例题\r\n示例' };

it('章节位置沿用原始 CRLF，用户、内容与来源绑定，改名不使引用失效', () => {
  const { chunks } = splitSource('user', base);
  expect(chunks.map(c => [c.lineStart, c.lineEnd, c.heading])).toEqual([[1, 2, '标题'], [3, 4, '例题']]);
  for (const chunk of chunks) expect(base.content.slice(chunk.start, chunk.end)).toBe(chunk.text);
  const first = (change = {}, id = 'user') => splitSource(id, { ...base, ...change }).chunks[0].id;
  expect(first({ title: '新名字' })).toBe(first());
  expect(first({ content: base.content + '变' })).not.toBe(first());
  expect(first({ id: 'another' })).not.toBe(first());
  expect(first({}, 'other')).not.toBe(first());
  expect(fingerprint(base)).not.toBe(fingerprint({ ...base, format: 'text' }));
});

it('长文重叠不拆代理对，跨边界词可检索且不跨代码块', () => {
  const content = '文'.repeat(639) + '😀' + '段'.repeat(79) + '多重共线性\n```js\nfn()\n```\n末尾';
  const { chunks } = splitSource('user', { ...base, content });
  expect(chunks[1].text).toContain('多重共线性');
  expect(chunks[1].text).not.toMatch(/^[\uDC00-\uDFFF]/);
  expect(chunks[2].text).toBe('```js\nfn()\n```\n');
  expect(chunks[3].text).toBe('末尾');
  expect(() => indexDocument({ ...base, format: 'text', normalizedContent: '', contentHash: '' }, 0)).toThrow();
});

it('空白 PDF 页占物理页码，分块不跨页，页内和全文偏移均可回跳', () => {
  const content = '第一页\f\f' + '说明\n'.repeat(400) + '公式\f';
  const { chunks } = splitSource('user', { ...base, format: 'pdf', content });
  expect(chunks.map(c => c.page)).toEqual([1, 3, 3]);
  for (const c of chunks) {
    expect(c.text).not.toContain('\f');
    expect(content.split('\f')[c.page! - 1].startsWith(c.text, c.pageOffset)).toBe(true);
    expect(content.slice(c.start, c.end)).toBe(c.text);
    expect(c.lineStart).toBe(content.slice(0, c.start).split('\n').length);
  }
});
