import { useEffect, useRef, useState } from 'react';
import type { Choice, Grade, QuizPaper, QuizRequest, SolvedQuestion } from '../../shared/quiz';
import type { DocumentSnapshot } from '../../shared/agent';
import { createAgentInput, type ScopedDocument } from '../utils/agentInput';
import { requestQuiz, submitQuiz } from '../services/quizApi';

type Session = {
  index: number;
  review: boolean;
  count: QuizRequest['count'];
  focus: string;
  answers: Partial<Record<number, Choice>>;
  attempt?: { paper: QuizPaper; source: DocumentSnapshot };
  grade?: Grade;
  error?: string;
  submitted?: boolean;
};
const initial: Session = { index: 0, review: false, count: 3, focus: '', answers: {} };

export function useQuiz(id: string, recordAnswers: (questions: SolvedQuestion[], choices: Choice[]) => void) {
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const session = sessions[id] ?? initial;
  const active = useRef<{ id: string; controller: AbortController } | null>(null);
  const [busy, setBusy] = useState<{ id: string; grading: boolean }>();
  useEffect(() => () => {
    active.current?.controller.abort();
    active.current = null;
  }, []);

  function patch(change: Partial<Session>, key = id) {
    setSessions(prev => ({ ...prev, [key]: { ...(prev[key] ?? initial), ...change } }));
  }
  function stop() {
    const controller = active.current?.controller;
    active.current = null;
    controller?.abort();
    setBusy(undefined);
  }
  async function run(grading: boolean, work: (signal: AbortSignal) => Promise<Partial<Session>>) {
    if (active.current || !id) return;
    const controller = new AbortController();
    active.current = { controller, id };
    setBusy({ id, grading });
    patch({ error: undefined, submitted: grading });
    try {
      const result = await work(controller.signal);
      if (active.current?.controller === controller) patch(result);
    } catch (error) {
      if (active.current?.controller !== controller) return;
      patch({ error: error instanceof Error && error.name === 'TimeoutError' ? '请求超时，请重试' :
        error instanceof TypeError ? '暂时无法连接测验服务，请检查后端' : error instanceof Error ? error.message : '测验失败，请重试' });
    } finally {
      if (active.current?.controller === controller) { active.current = null; setBusy(undefined); }
    }
  }
  function generate(doc: ScopedDocument) {
    if (doc.id !== id) return;
    return run(false, async signal => {
      const { documents: [source] } = await createAgentInput(id, [doc], '随堂测验', []);
      signal.throwIfAborted();
      const paper = await requestQuiz({ document: source, focus: session.focus, count: session.count }, signal);
      return { index: 0, attempt: { paper, source }, answers: {}, grade: undefined };
    });
  }
  function submit() {
    const attempt = session.attempt;
    if (!attempt || session.grade || attempt.paper.questions.some((_, i) => !session.answers[i])) return;
    const answers = attempt.paper.questions.map((_, i) => session.answers[i]!);
    return run(true, async signal => {
      const grade = await submitQuiz(attempt.paper, attempt.source, answers, signal);
      signal.throwIfAborted();
      recordAnswers(grade.questions, answers);
      return { grade };
    });
  }
  return {
    session, busy, patch, generate, submit, stop,
    reset: () => patch({ index: 0, attempt: undefined, grade: undefined, submitted: false, error: undefined, answers: {} }),
    clearDocument(key: string) {
      if (active.current?.id === key) stop();
      setSessions(prev => { const next = { ...prev }; delete next[key]; return next; });
    },
  };
}
export type QuizController = ReturnType<typeof useQuiz>;
