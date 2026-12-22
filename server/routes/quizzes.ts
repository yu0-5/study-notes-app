import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { gradeRequest, quizRequest, score, type SolvedQuestion } from '../../shared/quiz.js';
import { deepSeekQuiz, generateQuiz, quizSources, type QuizModel } from '../services/quiz.js';
import { abortable } from '../agent/runtime.js';

type Options = { acquire: () => (() => void) | null; model?: QuizModel; now?: () => number };

export function createQuizRouter({ acquire, model = deepSeekQuiz, now = Date.now }: Options) {
  const router = Router();
  const papers = new Map<string, { owner?: string; expires: number; questions: SolvedQuestion[]; submitted?: string }>();
  function prune() {
    const time = now();
    for (const [id, paper] of papers) if (paper.expires <= time) papers.delete(id);
  }
  router.post('/api/quizzes', async (req, res) => {
    const parsed = quizRequest.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ message: '请检查资料范围、主题和题量' }); return; }
    let sources;
    try { sources = quizSources(parsed.data); } catch {
      res.status(400).json({ message: '资料版本不一致，请重新打开资料' }); return;
    }
    if (!sources.length) { res.status(422).json({ message: '没有找到可出题的原文' }); return; }
    const release = acquire();
    if (!release) { res.status(409).json({ message: '已有模型任务进行中，请稍后再试' }); return; }
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
    try {
      const questions = await abortable(generateQuiz(parsed.data, sources, signal, model), signal);
      signal.throwIfAborted();
      if (!questions.length) {
        res.status(422).json({ message: '没有通过引用和答案复核的题目，请补充资料或更换范围。' }); return;
      }
      prune();
      if (papers.size >= 64) papers.delete(papers.keys().next().value!);
      const id = randomUUID();
      papers.set(id, { owner: res.locals.userId, questions, expires: now() + 2 * 3600000 });
      res.set('Cache-Control', 'no-store').json({ id, documentId: parsed.data.document.id, contentHash: parsed.data.document.contentHash,
        questions: questions.map(({ stem, options }) => ({ stem, options })) });
    } catch (error) {
      if (controller.signal.aborted || res.destroyed) return;
      const timeout = signal.aborted || (error instanceof Error && error.name === 'TimeoutError');
      res.status(timeout ? 504 : 502).json({ message: timeout ? '出题超时，请缩小范围后重试' :
        error instanceof Error && /^(模型配置|模型API|DeepSeek )/.test(error.message) ? error.message : '出题或答案复核失败，请稍后重试' });
    } finally {
      controller.abort(); res.off('close', close); release();
    }
  });

  router.post('/api/quizzes/grade', (req, res) => {
    const parsed = gradeRequest.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ message: '提交的答案格式有误' }); return; }
    prune();
    const { id, answers } = parsed.data;
    const paper = papers.get(id);
    if (!paper || paper.owner !== res.locals.userId) { res.status(410).json({ message: '测验已过期或服务已重启，请重新出题。' }); return; }
    if (paper.questions.length !== answers.length) { res.status(400).json({ message: '请完成全部题目' }); return; }
    const signature = answers.join('');
    if (paper.submitted && paper.submitted !== signature) {
      res.status(409).json({ message: '本次测验已经交卷，不能修改答案' }); return;
    }
    paper.submitted = signature;
    res.set('Cache-Control', 'no-store').json({ id, correct: score(paper.questions, answers), questions: paper.questions });
  });
  return router;
}
