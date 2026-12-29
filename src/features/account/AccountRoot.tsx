import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import App from '../../App';
import type { PublicUser } from '../../../shared/workspace';
import { bindAccount, jsonRequest } from '../../services/apiClient';
import { openCloud, type CloudSession } from '../../services/cloudWorkspace';
import './account.css';

type Session = { enabled: boolean; demo?: boolean; user?: PublicUser };
const reason = (error: unknown) => error instanceof Error ? error.message : '账号服务暂不可用';

function SignIn({ previous, onReady }: { previous?: PublicUser; onReady: (user: PublicUser) => Promise<void> }) {
  const [register, setRegister] = useState(false);
  const [email, setEmail] = useState(previous?.email ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { user } = await jsonRequest<{ user: PublicUser }>('/api/account/' + (register ? 'register' : 'login'), 'POST', { email, password });
      if (previous && previous.id !== user.id) throw new Error('账号不匹配，未提交原草稿');
      setPassword('');
      await onReady(user);
    } catch (err) { setError(reason(err)); }
    finally { setBusy(false); }
  }
  // 使用浏览器顶层，避免已打开的账号或闪卡对话框拦截重登操作。
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  const form = <main className="account-welcome">
    <form className="account-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <span className="account-brand">StudyNotes</span>
      <h1>{previous ? '请重新登录' : register ? '创建学习账号' : '登录学习工作台'}</h1>
      <p>{previous ? '会话已过期或账号已切换。登录原账号后再保存，草稿保留在当前页面。' : '同步资料、笔记与复习进度，换一台设备也能继续学习。'}</p>
      <label>邮箱<input autoComplete="username" type="email" required readOnly={!!previous} value={email} onChange={e => setEmail(e.target.value)} /></label>
      <label>密码<input type="password" minLength={10} maxLength={128} placeholder="至少 10 位" required
        autoComplete={register ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <button className="account-primary" disabled={busy}>{busy ? '请稍候…' : register ? '注册并登录' : '登录'}</button>
      {!previous && <button type="button" disabled={busy} onClick={() => { setRegister(!register); setError(''); }}>
        {register ? '已有账号，返回登录' : '创建账号'}</button>}
    </form>
  </main>;
  return previous ? <dialog className="account-reauth" aria-label="请重新登录" ref={dialog}
    onCancel={event => event.preventDefault()}>{form}</dialog> : form;
}

export function AccountRoot() {
  const [state, setState] = useState<'loading' | 'local' | 'login' | 'ready'>('loading');
  const [cloud, setCloud] = useState<CloudSession>();
  const [expired, setExpired] = useState(false);
  const [demo, setDemo] = useState(false);
  const [error, setError] = useState('');
  async function open(user: PublicUser) {
    bindAccount(user, () => setExpired(true));
    setCloud(await openCloud(user));
    setExpired(false);
    setState('ready');
  }
  useEffect(() => {
    let alive = true;
    async function load() {
      const response = await fetch('/api/account/session', { cache: 'no-store' });
      if (!alive) return;
      // 静态离线验收服务没有账号接口。
      if (response.status === 404) { setState('local'); return; }
      if (!response.ok) throw new Error('账号服务暂不可用');
      const session: Session = await response.json();
      if (!alive) return;
      if (!session.enabled) { setDemo(session.demo === true); setState('local'); }
      else if (!session.user) setState('login');
      else await open(session.user);
    }
    void load().catch(err => { if (alive) setError(reason(err)); });
    return () => { alive = false; bindAccount(); };
  }, []);
  useEffect(() => {
    if (!cloud || expired) return;
    const userId = cloud.user.id;
    let pending: AbortController | undefined;
    async function verify() {
      if (document.visibilityState === 'hidden') return;
      pending?.abort();
      pending = new AbortController();
      const { signal } = pending;
      try {
        const response = await fetch('/api/account/session', { cache: 'no-store', signal });
        if (!response.ok) return;
        const session: Session = await response.json();
        if (!signal.aborted && (!session.enabled || session.user?.id !== userId)) setExpired(true);
      } catch { /* 离线时允许继续编辑，保存时由服务端再次验证身份。 */ }
    }
    window.addEventListener('focus', verify);
    window.addEventListener('pageshow', verify);
    document.addEventListener('visibilitychange', verify);
    return () => {
      pending?.abort();
      window.removeEventListener('focus', verify);
      window.removeEventListener('pageshow', verify);
      document.removeEventListener('visibilitychange', verify);
    };
  }, [cloud, expired]);
  if (state === 'local') return <App demo={demo} />;
  if (state === 'login') return <SignIn onReady={open} />;
  if (!cloud) return <main className="account-welcome">{error
    ? <div role="alert">{error} <button onClick={() => location.reload()}>重新连接</button></div>
    : <p role="status">正在打开学习工作台…</p>}</main>;
  return <>
    <div className="account-host" inert={expired}><App cloud={cloud} suspended={expired} /></div>
    {expired && <SignIn previous={cloud.user} onReady={async user => {
      bindAccount(user, () => setExpired(true));
      setExpired(false);
    }} />}
  </>;
}
