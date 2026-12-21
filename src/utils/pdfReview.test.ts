import { afterEach, expect, it } from 'vitest';
import { reviewText } from '../../shared/vision';
import { scopePdf, coverageWarning } from './agentInput';
import { updatePdfPage } from './pdfReview';
import { validateTextFile } from '../services/documentImport';
import { loadWorkspace, saveWorkspace } from '../services/workspaceStorage';

const pdf = { id: 'pdf1', format: 'pdf' as const, title: '测试', content: '第一页\f\f第三页' };
afterEach(() => localStorage.clear());
it('允许 46.93 MiB PDF，限制 64 MiB，普通文本上限保持不变', () => {
  const file = (name: string, size: number) => ({ name, size }) as File;
  expect(validateTextFile(file('scan.PDF',49211634))).toBe('');
  expect(validateTextFile(file('scan.PDF',64*1024*1024+1))).toContain('64 MiB');
  expect(validateTextFile(file('t.md',1024*1024+1))).toContain('1 MiB');
});
it('待核对草稿不进入资料，确认后仍在第二页，批注与公式可恢复', () => {
  const text = reviewText({ blocks: [{ type: 'formula', text: '\\hat{a}' }, { type: 'annotation', text: '重点' }], uncertain: [] });
  const draft = updatePdfPage(pdf, { type: 'stage', page: 2, draft: { text, uncertain: ['上标'] } });
  expect(scopePdf(draft).content).toBe(pdf.content);
  expect(coverageWarning([scopePdf(draft, { from: 2, to: 3 })])).toContain('第 2 页');
  saveWorkspace([draft], {});
  const restored = loadWorkspace().documents[0];
  expect(restored.pdfReview?.[2].text).toBe('$$\n\\hat{a}\n$$\n\n【批注】重点');
  const verified = updatePdfPage(restored, { type: 'confirm', page: 2, text });
  saveWorkspace([verified], {});
  const saved = loadWorkspace().documents[0];
  expect(saved.pdfReview).toBeUndefined();
  expect(saved.pdfVerified).toEqual([2]);
  expect(saved.content).toBe('第一页\f' + text + '\f第三页');
  expect(coverageWarning([scopePdf(saved)])).toBe('');
});
it('混合页保留原文，拒绝越界及伪造分页', () => {
  expect(updatePdfPage(pdf, { type: 'confirm', page: 1, text: '补充' }).content).toBe('第一页\n\n补充\f\f第三页');
  expect(updatePdfPage(pdf, { type: 'confirm', page: 3, text: '\f插入' })).toBe(pdf);
  expect(updatePdfPage(pdf, { type: 'confirm', page: 4, text: '插入' })).toBe(pdf);
});
