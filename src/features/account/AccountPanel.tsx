import { useEffect, useRef, useState } from 'react';
import { clearAccountSession, jsonRequest } from '../../services/apiClient';
import { importLocalWorkspace, type CloudSession } from '../../services/cloudWorkspace';
import type { Workspace } from '../../hooks/useWorkspace';

export function AccountPanel({ cloud, workspace, onHistory, onClose }: {
  cloud: CloudSession; workspace: Workspace;
  onHistory?: () => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const { hasUnsavedChanges, isSaving, isReadingFile, saveConflict, documents } = workspace;
  const locked = busy || isSaving || isReadingFile;

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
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
  return <dialog className="account-panel" aria-label="账号与同步" ref={dialog} onCancel={onClose}>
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
    <div className="account-tools">
      <span>{isSaving ? '同步中…' : hasUnsavedChanges ? '有修改待同步' : '已与账号同步'}</span>
      {!cloud.migrated && !cloud.initial.revision && !documents.length &&
        <button disabled={locked || hasUnsavedChanges} onClick={migrate}>从本机迁移</button>}
      {onHistory && <button onClick={() => { onClose(); onHistory(); }}>学习历史</button>}
      <button disabled={locked || hasUnsavedChanges} onClick={() => location.reload()}>刷新同步</button>
      <button disabled={locked || hasUnsavedChanges} onClick={() => void perform(async () => {
        await jsonRequest('/api/account/logout', 'POST');
        clearAccountSession();
        location.reload();
      })}>退出登录</button>
    </div>
  </dialog>;
}
