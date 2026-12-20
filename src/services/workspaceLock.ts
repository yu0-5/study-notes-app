// Chrome/Edge 的 Web Locks 提供同源跨标签页互斥；不支持时退化为当前标签页串行。
// 调用方仍需在锁内复核修订号，不能用本函数替代版本检查。
let localQueue: Promise<unknown> | null = null;

export function withWorkspaceWriteLock<T>(operation: () => Promise<T>): Promise<T> {
  const locks = navigator.locks;
  if (locks) return locks.request('study-workspace-write', { mode: 'exclusive' }, operation);
  if (!localQueue) {
    // 空闲时立即进入操作，保留普通 localStorage 保存的同步提交语义，便于错误立即反馈。
    let result: Promise<T>;
    try { result = operation(); }
    catch (error) { return Promise.reject(error); }
    const pending = result.finally(() => { if (localQueue === pending) localQueue = null; });
    localQueue = pending;
    return pending;
  }
  const result = localQueue.then(operation, operation);
  const pending = result.finally(() => { if (localQueue === pending) localQueue = null; });
  localQueue = pending;
  return pending;
}
