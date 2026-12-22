import { useEffect, useRef, useState } from 'react';
import type { HistoryItem } from '../../../shared/workspace';
import type { StudyReport } from '../../../shared/agent';
import type { LessonCue } from '../../../shared/lesson';
import { MarkdownPreview } from '../../components/MarkdownPreview';
import { clearAccountSession, jsonRequest } from '../../services/apiClient';
import { importLocalWorkspace, type CloudSession } from '../../services/cloudWorkspace';
import type { Workspace } from '../../hooks/useWorkspace';

type Summary = { segments: LessonCue[]; history: { question: string; answer: string }[]; phase: string; step: number };
type Page = { items: HistoryItem[]; more: boolean };

export function AccountPanel({ cloud, workspace, onContinue, onClose }: {
  cloud: CloudSession; workspace: Workspace;
  onContinue: (item: HistoryItem) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<Page>({ items: [], more: false });
  const [detail, setDetail] = useState<{ item: HistoryItem; data: StudyReport | Summary }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const { hasUnsavedChanges, isSaving, isReadingFile, saveConflict, documents } = workspace;
  const locked = busy || isSaving || isReadingFile;

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let active = true;
    void jsonRequest<Page>('/api/history').then(data => { if (active) setPage(data); })
      .catch(() => { if (active) setMessage('读取历史记录失败，请重试'); });
    return () => { active = false; node.close(); };
  }, []);
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try { await action(); }
    catch (err) { setMessage(err instanceof Error ? err.message : '操作失败，请稍后重试'); }
    finally { setBusy(false); }
  }
  function migrate() {
    if (!confirm('将此浏览器已保存的资料、PDF 原件、笔记、计划、闪卡与错题复制到 ' + cloud.user.email + '？本机存档会保留。')) return;
    void perform(async () => { await importLocalWorkspace(); location.reload(); });
  }
  function backup() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({
      documents, notes: workspace.notesById, plan: workspace.plan, cards: workspace.cards, mistakes: workspace.mistakes,
    }, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'StudyNotes-本页草稿.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const current = detail && documents.find(d => d.id === detail.item.documentId);
  return <dialog className="account-panel" aria-label="账号与学习记录" ref={dialog} onCancel={onClose}>
    <header>
      <strong>{cloud.user.email}</strong>
      <button onClick={onClose}>关闭</button>
    </header>
    {saveConflict && <section role="alert">
      <p>另一设备已提交更新。可以下载本页的文本与进度，重新加载后手动合并。备份不含 PDF 原件。</p>
      <button onClick={backup}>下载本页草稿</button>
      <button onClick={() => { if (confirm('确认已保留草稿？将放弃本页未同步的修改。')) location.reload(); }}>加载最新版本</button>
    </section>}
    {hasUnsavedChanges && !saveConflict && <section>
      <p>{workspace.saveMessage || '本页有尚未同步的内容。'} 下载的草稿包含文本与进度，不含 PDF 原件。</p>
      <button disabled={locked} onClick={() => void workspace.saveNotes()}>立即同步</button>
      <button onClick={backup}>下载本页草稿</button>
    </section>}
    {message && <p role="alert">{message}</p>}
    {detail ? <article>
      <button onClick={() => setDetail(undefined)}>返回历史</button>
      <h2>{detail.item.title}</h2><p>{detail.item.goal}</p>
      {'sections' in detail.data ? <>
        {detail.data.sections.map(s => <section key={s.id}>
          <h3>{s.title}</h3><MarkdownPreview content={s.markdown} />
          {s.citations.map((c, i) => <blockquote key={i}>{c.evidence.title} {c.evidence.page && '第 ' + c.evidence.page + ' 页'} {c.quote}</blockquote>)}
        </section>)}
        {detail.data.limitations.map((l, i) => <p key={i}>{l}</p>)}
      </> : <>
        <p>上次进度 {Math.min(detail.data.step + 1, detail.data.segments.length)} / {detail.data.segments.length} 段</p>
        {detail.data.phase !== 'completed' && current && <button className="account-primary"
          onClick={() => onContinue(detail.item)}>继续这堂课</button>}
        {detail.data.segments.map((s, i) => <section key={s.id}><h3>第 {i + 1} 段</h3><MarkdownPreview content={s.narration} /></section>)}
        {detail.data.history.map((turn, i) => <section key={i}><h3>{turn.question}</h3><MarkdownPreview content={turn.answer} /></section>)}
      </>}
      {current && <button onClick={() => onContinue({ ...detail.item, kind: 'report' })}>打开原资料</button>}
    </article> : <>
      <div className="account-tools">
        <span>{isSaving ? '同步中…' : hasUnsavedChanges ? '有修改待同步' : '已与账号同步'}</span>
        {!cloud.migrated && !cloud.initial.revision && !documents.length &&
          <button disabled={locked || hasUnsavedChanges} onClick={migrate}>从本机迁移</button>}
        <button disabled={locked || hasUnsavedChanges} onClick={() => location.reload()}>刷新同步</button>
        <button disabled={locked || hasUnsavedChanges} onClick={() => void perform(async () => {
          await jsonRequest('/api/account/logout', 'POST');
          clearAccountSession();
          location.reload();
        })}>退出登录</button>
      </div>
      <h2>学习历史</h2>
      {!page.items.length && <p>完成研读或开始互动课堂后，可以在这里回看。</p>}
      {page.items.map(item => <button className="history-row" key={item.id} disabled={busy} onClick={() => void perform(async () => {
        const data = await jsonRequest<StudyReport | Summary>('/api/history/' + item.id);
        setDetail({ item, data });
      })}>
        <span>{item.kind === 'lesson' ? '课堂' : '研读'}</span>
        <strong>{item.title}</strong><small>{new Date(item.updatedAt).toLocaleString()}</small>
      </button>)}
      {page.more && <button disabled={busy} onClick={() => void perform(async () => {
        const more = await jsonRequest<Page>('/api/history?offset=' + page.items.length);
        setPage({ ...more, items: [...page.items, ...more.items] });
      })}>加载更多</button>}
    </>}
  </dialog>;
}
