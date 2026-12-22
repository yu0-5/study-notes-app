import { accountKey } from './apiClient';
// 会话级页面状态：刷新后恢复，关闭标签页即清除。
// 与工作区存档（localStorage）分开，不参与保存冲突检测，也不持久化用户资料内容。
export function readSession<T>(key: string): T | undefined {
  try {
    const raw = sessionStorage.getItem(accountKey(key));
    return raw === null ? undefined : JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function writeSession(key: string, value: unknown): void {
  try {
    sessionStorage.setItem(accountKey(key), JSON.stringify(value));
  } catch {
    // 会话状态恢复失败只影响体验，不阻断页面功能。
  }
}
