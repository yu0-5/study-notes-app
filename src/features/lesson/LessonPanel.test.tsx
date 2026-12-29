import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { LessonSnapshot } from '../../../shared/lesson';
import { lessonAction, reopenLesson, startLesson } from './lessonApi';
import LessonPanel from './LessonPanel';

vi.mock('../../utils/agentInput', () => ({
  agentScopeError: () => '', coverageWarning: () => '',
  createAgentInput: async (primaryDocumentId: string, _: unknown, goal: string) => ({ primaryDocumentId, goal }),
}));
vi.mock('./lessonApi', () => ({ startLesson: vi.fn(), lessonAction: vi.fn(), reopenLesson: vi.fn() }));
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
