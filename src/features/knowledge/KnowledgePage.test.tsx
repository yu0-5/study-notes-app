import { Activity } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { KnowledgeHit, KnowledgeResult } from '../../../shared/knowledge';
import type { StudyDocument } from '../../types/document';
import { DocumentReader } from '../../components/DocumentReader';
import KnowledgePage from './KnowledgePage';

const documents: StudyDocument[] = [
  { id: 'book', title: '课程讲义', format: 'text', content: '第一节\r\n本金乘以利率' },
  { id: 'pdf', title: '习题', format: 'pdf', content: '\f\f例题，年利率为百分之五' },
];
const text: KnowledgeHit = {
  id: 'a', documentId: 'book', title: '课程讲义', heading: '第一节',
  text: '本金乘以利率', start: 5, end: 11, score: 1, terms: ['利率'], lineStart: 2, lineEnd: 2,
};
const pdf: KnowledgeHit = {
  ...text, id: 'b', documentId: 'pdf', title: '习题', heading: '',
  text: '年利率为百分之五', start: 5, end: 13, page: 3, pageOffset: 3,
};
const found: KnowledgeResult = {
  hits: [text, pdf], documents: 2, chunks: 2, revision: 4, answerMode: 'model', denseUsed: false, denseAvailable: false,
};
const workspace = {
  documents, revision: 4, saveConflict: '', saveMessage: '', isSaving: false, isReadingFile: false,
  hasUnsavedChanges: false, saveNotes: vi.fn(), appendNote: vi.fn(() => ({ ok: true, message: '' })),
};
const props = { workspace, onLibrary: vi.fn(), modelBusy: false, onOpen: vi.fn() };
const request = vi.fn<typeof fetch>();
const respond = (value: unknown) => request.mockResolvedValueOnce(Response.json(value));
const button = (name: string) => screen.getByRole('button', { name });
const query = () => screen.getByLabelText('检索问题');
function search() {
  fireEvent.change(query(), { target: { value: '利率' } });
  fireEvent.click(button('检索'));
}

beforeEach(() => { vi.stubGlobal('fetch', request.mockReset()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('限制资料范围，仅在明确点击后发送片段编号，回答可定位到 PDF 并附出处存入笔记', async () => {
  respond({ ...found, hits: [pdf] });
  render(<KnowledgePage {...props} />);
  fireEvent.click(screen.getByLabelText('课程讲义'));
  search();
  await screen.findByText('查看原文');
  expect(request).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ query: '利率', documentIds: ['pdf'], revision: 4 });
  respond({ insufficient: false, points: [{ text: '例题利率是 5%。', sourceId: 'b', quote: '百分之五' }] });
  fireEvent.click(button('根据所选片段回答'));
  await screen.findByText('例题利率是 5%。');
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ query: '利率', ids: ['b'], revision: 4 });
  fireEvent.click(screen.getByTitle('定位至引用原文'));
  expect(props.onOpen).toHaveBeenCalledWith('pdf', { page: 3, offset: 7, length: 4 });
  fireEvent.click(button('加入笔记'));
  expect(workspace.appendNote).toHaveBeenCalledWith(expect.stringContaining('习题 [第 3 页](#study-pdf?documentId=pdf&page=3&offset=7'), 'pdf');
  expect(screen.queryByText('加入笔记')).toBeNull();
});

it('仅本地检索时仍能打开原文，按 CRLF 换算 TXT 高亮，切回知识库保留结果', async () => {
  respond({ ...found, answerMode: 'off' });
  const page = (visible: boolean) => <Activity mode={visible ? 'visible' : 'hidden'}><KnowledgePage {...props} /></Activity>;
  const { rerender } = render(page(true));
  search();
  await screen.findByText(/尚未配置问答模型/);
  expect(screen.queryByText('根据所选片段回答')).toBeNull();
  fireEvent.click(screen.getAllByText('查看原文')[0]);
  const mark = { page: 1, offset: 4, length: 6 };
  expect(props.onOpen).toHaveBeenCalledWith('book', mark);
  rerender(page(false));
  rerender(page(true));
  expect(screen.getAllByText('查看原文')).toHaveLength(2);
  const { container } = render(<DocumentReader document={documents[0]} page={1} onPage={vi.fn()} mark={mark} />);
  expect(container.querySelector('mark')?.textContent).toEqual(text.text);
});

it('资料未同步时先提示同步，未找到原文时不能问答，语义增强必须另行点击', async () => {
  const { rerender } = render(<KnowledgePage {...props} workspace={{ ...workspace, hasUnsavedChanges: true }} />);
  search();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(button('立即同步'));
  expect(workspace.saveNotes).toHaveBeenCalledOnce();
  rerender(<KnowledgePage {...props} />);
  respond({ ...found, hits: [], denseAvailable: true });
  fireEvent.click(button('检索'));
  await screen.findByText('未找到相关原文');
  expect(screen.queryByText('根据所选片段回答')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  respond({ ...found, denseAvailable: true, denseUsed: true });
  fireEvent.click(button('语义增强'));
  await screen.findByText('语义增强结果');
  expect(JSON.parse(String(request.mock.calls[1][1]?.body)).dense).toBe(true);
});

it('不展示失效片段和未经勾选的引文，证据不足时允许换片段', async () => {
  respond({ ...found, hits: [{ ...pdf, pageOffset: 0 }] });
  render(<KnowledgePage {...props} />);
  search();
  expect((await screen.findByRole('alert')).textContent).toContain('片段与当前资料不一致');
  respond(found);
  search();
  const choice = await screen.findByLabelText('选择片段 2 习题');
  fireEvent.click(choice);
  respond({ insufficient: false, points: [{ text: '不应展示的文字', sourceId: 'b', quote: '百分之五' }] });
  fireEvent.click(button('根据所选片段回答'));
  expect((await screen.findByRole('alert')).textContent).toContain('无法核对');
  expect(screen.queryByText('不应展示的文字')).toBeNull();
  respond({ insufficient: true, points: [] });
  fireEvent.click(button('根据所选片段回答'));
  await screen.findByText(/当前片段不足/);
  expect(screen.queryByText('加入笔记')).toBeNull();
  fireEvent.click(choice);
  expect(button('根据所选片段回答')).toBeDefined();
});

it('取消后旧请求迟到也不能覆盖最新检索', async () => {
  let resolve!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise(response => { resolve = response; }));
  render(<KnowledgePage {...props} />);
  search();
  fireEvent.click(button('取消'));
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  respond({ ...found, hits: [] });
  search();
  await screen.findByText('未找到相关原文');
  await act(async () => resolve(Response.json(found)));
  expect(screen.queryByText('查看原文')).toBeNull();
});

it('默认最多勾选六条，取消勾选后才可换入其他片段', async () => {
  const hits = Array.from({ length: 7 }, (_, i) => ({ ...text, id: String(i) }));
  respond({ ...found, hits });
  render(<KnowledgePage {...props} />);
  search();
  const boxes = await screen.findAllByRole<HTMLInputElement>('checkbox', { name: /^选择片段/ });
  expect(boxes.filter(box => box.checked)).toHaveLength(6);
  expect(boxes[6].disabled).toBe(true);
  fireEvent.click(boxes[0]);
  expect(boxes[6].disabled).toBe(false);
  fireEvent.click(boxes[6]);
  respond({ points: [], insufficient: true });
  fireEvent.click(button('根据所选片段回答'));
  await screen.findByText(/当前片段不足/);
  expect(JSON.parse(String(request.mock.calls[1][1]?.body)).ids).toEqual(['1', '2', '3', '4', '5', '6']);
});

it('离开页面时中止问答，返回后可再提问，资料变化后不保留旧引用', async () => {
  respond(found);
  const page = (visible: boolean, data = workspace) => <Activity mode={visible ? 'visible' : 'hidden'}>
    <KnowledgePage {...props} workspace={data} />
  </Activity>;
  const { rerender } = render(page(true));
  search();
  const ask = await screen.findByText('根据所选片段回答');
  request.mockReturnValueOnce(new Promise(() => {}));
  fireEvent.click(ask);
  rerender(page(false));
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
  rerender(page(true));
  await screen.findByText('根据所选片段回答');
  rerender(page(true, { ...workspace, revision: 5, documents: [documents[0]] }));
  expect(screen.queryByText('查看原文')).toBeNull();
  expect(screen.queryByText('根据所选片段回答')).toBeNull();
});
