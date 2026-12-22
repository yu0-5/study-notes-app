import { workspaceSchema, type PublicUser, type WorkspaceData } from '../../shared/workspace';
import { readPdf } from './pdfStorage';
import { apiFetch, jsonRequest } from './apiClient';
import { loadWorkspace } from './workspaceStorage';

export type CloudSession = {
  user: PublicUser;
  demo: boolean;
  initial: WorkspaceData;
  migrated: boolean;
  recent: string[];
};
export async function openCloud(user: PublicUser): Promise<CloudSession> {
  const { migrated, recent, ...data } = await jsonRequest<WorkspaceData & { migrated: boolean; recent: string[] }>('/api/workspace');
  const parsed = workspaceSchema.safeParse(data);
  if (!parsed.success) throw new Error('账号存档校验失败，已暂停打开以保护原资料');
  const { demo } = await jsonRequest<{ demo: boolean }>('/api/health');
  return { user, demo, recent, initial: parsed.data, migrated };
}

export async function fetchOriginal(id: string) {
  const response = await apiFetch('/api/workspace/pdf/' + encodeURIComponent(id));
  if (!response.ok) throw new Error('无法加载账号中的 PDF 原件');
  return response.blob();
}

async function upload(file: Blob) {
  const response = await apiFetch('/api/workspace/pdf', {
    method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file,
  });
  if (!response.ok) throw new Error('PDF 上传失败，请重试');
  return (await response.json()).key as string;
}

export async function putWorkspace(data: Omit<WorkspaceData, 'uploads'>, files: Map<string, Blob>, migration = false) {
  const uploads: Record<string, string> = {};
  for (const [id, file] of files) uploads[id] = await upload(file);
  return jsonRequest<{ revision: number; status: 'saved' | 'already' }>(
    '/api/workspace' + (migration ? '/migrate' : ''), 'PUT', { ...data, uploads });
}

export async function importLocalWorkspace() {
  const local = loadWorkspace(true);
  if (local.error || local.cardWarning || local.mistakeWarning || local.planWarning) {
    throw new Error('本机存档存在异常，已停止迁移。请先在本地模式核对资料。');
  }
  if (!local.documents.length) throw new Error('此浏览器地址下没有已保存的本地资料');
  const data = workspaceSchema.safeParse({
    revision: 0, documents: local.documents, notes: local.notes,
    cards: local.cards, mistakes: local.mistakes, plan: local.plan,
  });
  if (!data.success) throw new Error('本机数据含失效引用或未归档笔记，已保留原存档，请先检查');
  const files = new Map<string, Blob>();
  for (const doc of local.documents.filter(d => d.format === 'pdf')) {
    const file = await readPdf(doc.id);
    if (!file) throw new Error('缺少《' + doc.title + '》的原件，迁移未完成');
    files.set(doc.id, file);
  }
  return putWorkspace(data.data, files, true);
}
