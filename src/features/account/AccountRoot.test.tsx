import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiFetch, bindAccount, clearAccountSession } from '../../services/apiClient';
import { readSession, writeSession } from '../../services/sessionState';
import { AccountRoot } from './AccountRoot';

vi.mock('../../App', () => ({
  default: () => <dialog ref={node => { node?.showModal(); }}><textarea aria-label="草稿" /></dialog>,
}));
vi.mock('../../services/cloudWorkspace', () => ({ openCloud: async (user: unknown) => ({ user }) }));

const owner = { id: 'a', email: 'a@example.org' };
const session = (user = owner) => Response.json({ enabled: true, user });
const request = vi.fn<typeof fetch>();

beforeEach(() => {
  // jsdom 尚未实现原生模态框。
  vi.stubGlobal('fetch', request.mockReset().mockImplementation(async () => session()));
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; },
  });
});
afterEach(() => {
  cleanup();
  bindAccount();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});

it('在已打开的原生对话框上方重登，原账号验证成功后恢复草稿', async () => {
  render(<AccountRoot />);
  const draft = await screen.findByLabelText('草稿');
  fireEvent.change(draft, { target: { value: '保留这段文字' } });
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await act(async () => { await apiFetch('/api/history'); });
  const prompt = screen.getByRole('dialog', { name: '请重新登录' });
  expect(prompt.hasAttribute('open')).toBe(true);
  expect(fireEvent(prompt, new Event('cancel', { cancelable: true }))).toBe(false);
  expect((screen.getByLabelText('邮箱') as HTMLInputElement).readOnly).toBe(true);
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'example-only' } });
  request.mockResolvedValueOnce(session({ id: 'b', email: 'b@example.org' }));
  fireEvent.click(screen.getByRole('button', { name: '登录' }));
  expect(await screen.findByRole('alert')).toBeDefined();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登录' })); });
  expect(screen.queryByText('请重新登录')).toBeNull();
  expect(screen.getByDisplayValue('保留这段文字')).toBe(draft);
});

it.each(['focus', 'pageshow'])('收到 %s 时复核会话，发现其他标签已换号则锁定原工作区', async event => {
  // 等待首次登录及事件监听完成，避免在草稿刚挂载时提前触发事件。
  await act(async () => { render(<AccountRoot />); });
  await screen.findByLabelText('草稿');
  request.mockResolvedValueOnce(session({ id: 'b', email: 'b@example.org' }));
  fireEvent(window, new Event(event));
  expect(await screen.findByText('请重新登录')).toBeDefined();
  expect(screen.getByDisplayValue(owner.email)).toBeDefined();
});

it('旧请求的 401 不影响重新认证后的同一用户，请求头仍绑定原账号', async () => {
  bindAccount(owner, vi.fn());
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  const pending = apiFetch('/api/workspace', { method: 'PUT' });
  const expired = vi.fn();
  bindAccount(owner, expired);
  await pending;
  expect(expired).not.toHaveBeenCalled();
  expect(new Headers(request.mock.calls[0][1]?.headers).get('X-Study-User')).toBe(owner.id);
});

it('切换账号后忽略旧请求结果，退出只清除当前账号的页面状态', async () => {
  writeSession('selected', 'local');
  bindAccount(owner);
  writeSession('selected', 'A');
  const pending = apiFetch('/api/workspace');
  bindAccount({ id: 'b', email: 'b@example.org' });
  await expect(pending).rejects.toThrow('账号已切换');
  expect(readSession('selected')).toBeUndefined();
  writeSession('selected', 'B');
  clearAccountSession();
  expect(readSession('selected')).toBeUndefined();
  bindAccount(owner);
  expect(readSession('selected')).toBe('A');
  bindAccount();
  expect(readSession('selected')).toBe('local');
});
