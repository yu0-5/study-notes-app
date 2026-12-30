import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { LessonSnapshot } from '../../../shared/lesson';
import { lessonAction, reopenLesson, startLesson, streamTranscript } from './lessonApi';
import { createLessonPlayer, startLessonMic } from './lessonMedia';
import LessonPanel from './LessonPanel';

vi.mock('../../utils/agentInput', () => ({
  agentScopeError: () => '', coverageWarning: () => '',
  createAgentInput: async (primaryDocumentId: string, _: unknown, goal: string) => ({ primaryDocumentId, goal }),
}));
vi.mock('./lessonApi', () => ({ startLesson: vi.fn(), lessonAction: vi.fn(), reopenLesson: vi.fn(), streamTranscript: vi.fn() }));
vi.mock('./lessonMedia', () => ({ createLessonPlayer: vi.fn(), startLessonMic: vi.fn(), isPlaybackEcho: () => false }));
afterEach(cleanup);

const props = {
  primaryId: 'book', scope: [], disabled: false, visible: true, onPractice: vi.fn(), onBusy: vi.fn(),
  onStart: vi.fn(), onRelease: vi.fn(), onCitation: vi.fn(), onNote: () => true,
};
const checking: LessonSnapshot = {
  lessonId: crypto.randomUUID(), title: 'OLS 无偏性', phase: 'checking', step: 2, total: 3, turn: 4, revision: 5,
  voice: 'unavailable', limitations: [], question: '为什么无偏？', outcome: null, latestAnswer: null,
  lastPlayedId: 'question', cue: null,
};

it('语音判分失败后，可以手动取回转写编辑重试，不覆盖已有草稿', async () => {
  const lesson: LessonSnapshot = { ...checking, voice: 'demo' };
  vi.mocked(startLesson).mockResolvedValueOnce(lesson);
  vi.mocked(createLessonPlayer).mockReturnValueOnce({
    context: { resume: async () => {} } as AudioContext, close: vi.fn(), stop: vi.fn(), play: vi.fn(),
  });
  vi.mocked(lessonAction).mockResolvedValueOnce({ ...lesson, phase: 'listening', revision: 6, turn: 5 })
    .mockRejectedValueOnce(new Error('未能生成完整内容')).mockResolvedValue({ ...lesson, phase: 'stopped', revision: 7 });
  vi.mocked(streamTranscript).mockReturnValueOnce({
    result: Promise.resolve('扰动项条件均值为零'), write: vi.fn(), finish: vi.fn(),
  });
  render(<LessonPanel {...props} initialGoal="无偏性" />);
  fireEvent.click(screen.getByText('开始讲解'));
  const input = await screen.findByLabelText('回答或追问');
  fireEvent.change(input, { target: { value: '我的草稿' } });
  fireEvent.click(screen.getByText('开启麦克风'));
  await screen.findByText('关闭麦克风');
  const mic = vi.mocked(startLessonMic).mock.calls[0][2];
  await act(async () => { mic.start(); mic.end(); });
  expect(await screen.findByText('未能生成完整内容')).toBeTruthy();
  expect(screen.getByDisplayValue('我的草稿')).toBeTruthy();
  expect(screen.queryByText('填入输入框')).toBeNull();
  fireEvent.change(input, { target: { value: '' } });
  fireEvent.click(screen.getByText('填入输入框'));
  expect(screen.getByDisplayValue('扰动项条件均值为零')).toBeTruthy();
  expect(lessonAction).toHaveBeenCalledTimes(2);
});

it('自动带入问题，手动编辑目标和课堂追问后再切换时保留草稿', async () => {
  vi.mocked(startLesson).mockResolvedValue(checking);
  vi.mocked(lessonAction).mockResolvedValue({ ...checking, phase: 'stopped', revision: 6 });
  const { rerender } = render(<LessonPanel {...props} initialGoal="第一个问题" />);
  rerender(<LessonPanel {...props} initialGoal="第二个问题" />);
  fireEvent.change(screen.getByDisplayValue('第二个问题'), { target: { value: '我的问题' } });
  rerender(<LessonPanel {...props} initialGoal="其他问题" />);
  expect(screen.getByDisplayValue('我的问题')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '开始讲解' }));
  fireEvent.change(await screen.findByLabelText('回答或追问'), { target: { value: '还没有回答完' } });
  rerender(<LessonPanel {...props} visible={false} />);
  rerender(<LessonPanel {...props} />);
  expect(screen.getByDisplayValue('还没有回答完')).toBeTruthy();
  expect(screen.queryByText('再练几题')).toBeNull();
  expect(lessonAction).not.toHaveBeenCalled();
});

it('从历史恢复后保留原学习目标，反馈确认完毕才允许进入可选练习', async () => {
  vi.mocked(reopenLesson).mockResolvedValue({
    lesson: checking, input: {
      goal: '逐步推导无偏性', primaryDocumentId: 'book', documents: [], requestId: crypto.randomUUID(),
      taskType: 'study_materials', history: [],
    },
  });
  const reply: LessonSnapshot = { ...checking, phase: 'explaining', question: null, revision: 6, outcome: 'understood',
    cue: { id: 'reply', kind: 'feedback', title: '一起确认', narration: '你的理解是对的。', citations: [], board: [] } };
  vi.mocked(lessonAction).mockResolvedValueOnce(reply)
    .mockResolvedValueOnce({ ...reply, revision: 7, phase: 'completed', cue: null });
  render(<LessonPanel {...props} resumeId={checking.lessonId} initialGoal="另一个问题" />);
  fireEvent.click(screen.getByText('从上次进度继续'));
  fireEvent.change(await screen.findByLabelText('回答或追问'), { target: { value: '误差期望为 0' } });
  fireEvent.click(screen.getByText('提交答案'));
  const finish = await screen.findByText('反馈已读完');
  expect(screen.queryByText('再练几题')).toBeNull();
  fireEvent.click(finish);
  const practice = await screen.findByText('再练几题');
  expect(props.onPractice).not.toHaveBeenCalled();
  fireEvent.click(practice);
  expect(props.onPractice).toHaveBeenCalledWith('逐步推导无偏性');
});
