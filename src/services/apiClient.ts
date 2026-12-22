import type { PublicUser } from '../../shared/workspace.js';

let current: (PublicUser & { onExpired?: () => void }) | undefined;
export function bindAccount(user?: PublicUser, onExpired?: () => void) {
  current = user && { ...user, onExpired };
}
export function accountKey(key: string) { return current ? 'study:' + current.id + ':' + key : key; }
export function clearAccountSession() {
  if (!current) return;
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(accountKey(''))) sessionStorage.removeItem(key);
  } catch { /* 浏览器可能禁用了会话存储。 */ }
}

// 页面身份与 HttpOnly 会话必须同时匹配，防止多标签页换号时写错工作区。
export async function apiFetch(path: string, init?: RequestInit) {
  const account = current;
  if (!account) return fetch(path, init);
  const headers = new Headers(init?.headers);
  headers.set('X-Study-Client', '1');
  headers.set('X-Study-User', account.id);
  const response = await fetch(path, { ...init, headers });
  // 同一账号重新登录也会产生新绑定，旧请求不能锁定新会话。
  if (account.id !== current?.id) throw new Error('账号已切换，已忽略旧请求');
  if (response.status === 401 && current === account) account.onExpired?.();
  return response;
}

export class VersionConflict extends Error {}
export async function jsonRequest<T>(path: string, method = 'GET', payload?: unknown): Promise<T> {
  const headers = { 'X-Study-Client': '1', 'Content-Type': 'application/json' };
  const init = { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) };
  const response = path.startsWith('/api/account/') && !path.endsWith('logout')
    ? await fetch(path, init) : await apiFetch(path, init);
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => null);
  if (response.status === 409 && path.startsWith('/api/workspace')) throw new VersionConflict('账号中已有更新，未覆盖远端内容');
  if (!response.ok || !result) throw new Error(result && typeof result === 'object' && 'message' in result && typeof result.message === 'string' ? result.message : '暂时无法连接账号服务，请稍后重试');
  return result as T;
}
export function isCloud() { return Boolean(current); }
