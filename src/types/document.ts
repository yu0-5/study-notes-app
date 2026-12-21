import type { PdfReview } from '../utils/pdfReview.js';

export type StudyDocument = {
  pdfLayout?: import('../../shared/blocks.js').Layout;
  pdfReview?: PdfReview;
  pdfVerified?: number[];
  id: string;
  /** 仅用于兼容旧存档；界面和新建资料不再使用项目分组。 */
  projectId?: string;
  title: string;
  format: 'text' | 'markdown' | 'pdf';
  content: string;
};

export type DocumentImportResult =
  | { ok: true; document: StudyDocument }
  | { ok: false; message: string };

export type DocumentImporter = (file: File) => Promise<DocumentImportResult>;
