/// <reference types="node" />
import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App';
import { streamAgent } from '../services/agentApi';
import { finishAgent } from './agentFixture';
import type { StudyReport } from '../../shared/agent';

vi.mock('../services/agentApi', () => ({ streamAgent: vi.fn() }));
vi.mock('../services/pdfDocument', () => ({ extractPdf: async () => '第一页定义。\f第二页是确认与计量。' }));
vi.mock('../services/pdfStorage', () => ({ updatePdfs: vi.fn(async () => undefined), readPdf: vi.fn() }));
vi.mock('../components/PdfReader', () => ({ PdfReader: ({ document, page }: { document: { title: string }; page: number }) =>
  <div data-testid="pdf-page">{document.title} · 第 {page} 页</div> }));

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  localStorage.setItem('study-workspace-v1', JSON.stringify({ documents: [], notes: {} }));
  vi.mocked(streamAgent).mockReset().mockImplementation(async (input, _signal, onEvent) => {
    const doc = input.documents[0];
    const quote = '第二页是确认与计量。';
    const start = doc.normalizedContent.indexOf(quote);
    const report: StudyReport = { title: 'PDF 研读报告', limitations: [], sections: [{
      id: 's', title: '第二页重点', markdown: '确认与计量需要区分。', basis: 'source', citations: [{
        evidenceId: 'pdf-e', quote, evidence: { evidenceId: 'pdf-e', documentId: doc.id, title: doc.title,
          contentHash: doc.contentHash, chunkId: 'c', start, end: start + quote.length,
          lineStart: 2, lineEnd: 2, text: quote, page: 2 },
      }] }] };
    return finishAgent(input, onEvent, report);
  });
});
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); });

it('新导入 PDF 研读后自动落盘，同标签刷新恢复资料、报告和引用页码', async () => {
  const first = render(<App />);
  const file = new File(['%PDF-1.7'], '会计讲义.pdf');
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(8) });
  await act(async () => {
    fireEvent.change(first.container.querySelector('.home-page input[type="file"]')!, { target: { files: [file] } });
  });
  fireEvent.change(screen.getByRole('textbox', { name: '学习诉求' }), { target: { value: '讲解第二页' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送' })); });
  expect(await screen.findByRole('heading', { name: 'PDF 研读报告' })).toBeDefined();
  await waitFor(() => expect(JSON.parse(localStorage.getItem('study-workspace-v1')!).documents).toHaveLength(1));

  first.unmount();
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'PDF 研读报告' })).toBeDefined();
  expect(screen.getByTestId('pdf-page').textContent).toContain('会计讲义');
  fireEvent.click(screen.getByRole('button', { name: '会计讲义 · 第 2 页' }));
  expect(screen.getByTestId('pdf-page').textContent).toBe('会计讲义 · 第 2 页');
});
