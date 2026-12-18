/// <reference types="node" />
import { webcrypto } from 'node:crypto';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAgentRun } from './useAgentRun';
import { streamAgent } from '../services/agentApi';
import { finishAgent, fixtureReport } from '../test/agentFixture';
import type { AgentEvent, AgentRunRequest, StudyReport } from '../../shared/agent';
vi.mock('../services/agentApi', () => ({ streamAgent: vi.fn() }));
const a = { id: 'a', title: '资料 A', content: '状态提升到公共父组件。', projectId: 'p', format: 'text' as const };
const b = { ...a, id: 'b', title: '资料 B' };
type Pending = { input: AgentRunRequest; signal: AbortSignal; onEvent: (event: AgentEvent) => void; resolve: (report: StudyReport) => void; reject: (error: Error) => void };
let pending: Pending[];
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto); pending = [];
  vi.mocked(streamAgent).mockReset().mockImplementation((input, signal, onEvent) => new Promise((resolve, reject) => pending.push({ input, signal, onEvent, resolve, reject })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); });
function setup() { return renderHook(({ current, docs }) => useAgentRun(docs, current, false), { initialProps: { current: a, docs: [a, b] } }); }
async function send(hook: ReturnType<typeof setup>, goal = '解释') {
  const length = pending.length;
  act(() => { void hook.result.current.send(goal); });
  await waitFor(() => expect(pending).toHaveLength(length + 1));
}
it('选择多资料并固定输入，切换隔离草稿；删除参与资料取消但不复活旧任务', async () => {
  const hook = setup(); act(() => hook.result.current.toggleDocument('b')); await send(hook);
  expect(pending[0].input.documents.map(d => d.id)).toEqual(['a', 'b']);
  act(() => hook.result.current.changeDraft('A 的下一问'));
  hook.rerender({ current: b, docs: [a, b] }); expect(hook.result.current.draft).toBe('');
  act(() => hook.result.current.clearDocument('a'));
  expect(pending[0].signal.aborted).toBe(true);
  hook.rerender({ current: b, docs: [b] }); await send(hook, 'B 新问');
  await act(async () => { finishAgent(pending[0].input, pending[0].onEvent); pending[0].resolve(fixtureReport); });
  expect(hook.result.current.isReplying).toBe(true);
  expect(hook.result.current.records[0].goal).toBe('B 新问');
  await act(async () => { const report = finishAgent(pending[1].input, pending[1].onEvent); pending[1].resolve(report); });
  expect(hook.result.current.records[0].status).toBe('completed');
});
it('停止立即失效，重试用原快照与新 ID，保留下一问；迟到失败不解锁新任务', async () => {
  const hook = setup(); await send(hook);
  act(() => { hook.result.current.changeDraft('下一问'); hook.result.current.stop(); });
  expect(hook.result.current.records[0].status).toBe('cancelled');
  act(() => { void hook.result.current.retryLastReply(); });
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[1].input.documents).toEqual(pending[0].input.documents);
  expect(pending[1].input.requestId).not.toBe(pending[0].input.requestId);
  expect(hook.result.current.draft).toBe('下一问');
  await act(async () => { pending[0].reject(new Error('迟到失败')); });
  expect(hook.result.current.isReplying).toBe(true);
});
it('准备快照时同步重入被挡住，卸载取消；超长范围不发请求', async () => {
  const hook = setup(); act(() => { void hook.result.current.send('一'); void hook.result.current.send('二'); });
  await waitFor(() => expect(pending).toHaveLength(1));
  hook.unmount(); expect(pending[0].signal.aborted).toBe(true);
  const long = renderHook(() => useAgentRun([{ ...a, content: '字'.repeat(50001) }], { ...a, content: '字'.repeat(50001) }, false));
  act(() => { void long.result.current.send('解释'); }); expect(pending).toHaveLength(1);
  expect(long.result.current.sourceError).toContain('50000');
});

it('刷新后恢复研读报告与草稿，运行中的任务标记为已中断', async () => {
  const first = setup();
  await send(first, '进程和线程的区别');
  await act(async () => { const report = finishAgent(pending[0].input, pending[0].onEvent); pending[0].resolve(report); });
  act(() => { first.result.current.changeDraft('下一问草稿'); });
  expect(first.result.current.records[0].status).toBe('completed');
  first.unmount();

  // 模拟刷新：会话状态写入 sessionStorage，新 Hook 实例恢复报告与草稿。
  const restored = setup();
  expect(restored.result.current.records[0].goal).toBe('进程和线程的区别');
  expect(restored.result.current.records[0].status).toBe('completed');
  expect(restored.result.current.records[0].report?.title).toBe(fixtureReport.title);
  expect(restored.result.current.draft).toBe('下一问草稿');
  expect(restored.result.current.isReplying).toBe(false);

  // 中断的任务不会被复活为运行中。
  await send(restored, '新的追问');
  restored.unmount();
  const afterRefresh = setup();
  expect(afterRefresh.result.current.records.at(-1)?.status).toBe('cancelled');
  expect(afterRefresh.result.current.records.at(-1)?.error).toContain('中断');
});
