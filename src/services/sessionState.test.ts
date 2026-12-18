import { afterEach, expect, it } from 'vitest';
import { readSession, writeSession } from './sessionState';

afterEach(() => { sessionStorage.clear(); });

it('会话状态可写入并读回，刷新语义为保留、关闭即清除', () => {
  writeSession('study-view', 'workspace');
  expect(readSession('study-view')).toBe('workspace');
  writeSession('study-agent-session', { drafts: { a: '草稿' } });
  expect(readSession('study-agent-session')).toEqual({ drafts: { a: '草稿' } });
});

it('读取不存在或损坏的会话状态时回退为空，不抛出异常', () => {
  expect(readSession('missing')).toBeUndefined();
  sessionStorage.setItem('broken', '{not-json');
  expect(readSession('broken')).toBeUndefined();
});
