import { useEffect, useMemo, useRef } from 'react';
import { counts, mistakeKey, type Mistake } from '../../shared/quiz';
import { PAGE_BREAK } from '../../shared/pdf';
import { coverageWarning, agentScopeError, type PageRange, type ScopedDocument } from '../utils/agentInput';
import { pageLabel } from '../utils/planBuilder';
import type { QuizController } from '../hooks/useQuiz';
import '../styles/quiz.css';

import { Options, Explanation, Review } from './QuizQuestion';

export type QuizPanelProps = {
  quiz: QuizController;
  source: ScopedDocument;
  range?: PageRange;
  onRange: (range: PageRange) => void;
  onPage: (page: number) => void;
  disabled: boolean;
  modelBusy: boolean;
  mistakes: Mistake[];
  dirty: boolean;
  saveMessage: string;
  onSave: () => Promise<boolean>;
  onForget: (key: string) => void;
};

export function QuizPanel({ quiz, source, range, onRange, onPage, disabled, modelBusy, mistakes, dirty, saveMessage, onSave, onForget }: QuizPanelProps) {
  const root = useRef<HTMLElement>(null);
  const { index, review } = quiz.session;
  const setIndex = (index: number) => quiz.patch({ index });
  const setReview = (review: boolean) => quiz.patch({ review });
  const { attempt, grade, error, answers, count, focus, submitted } = quiz.session;
  const paper = attempt?.paper;
  const ownTask = quiz.busy?.id === source.id;
  const scope = range ?? { from: 1, to: source.pageCount ?? 1 };
  const problem = useMemo(() => agentScopeError([source]), [source]);
  const amount = paper?.questions.length ?? 0;
  const answered = Object.keys(answers).length;
  const active = Math.min(index, amount - 1);
  const start = attempt?.source.firstPage;
  const paperPages = start && attempt ? { from: start, to: start + attempt.source.normalizedContent.split(PAGE_BREAK).length - 1 } : undefined;
  const changedRange = paperPages && (scope.from !== paperPages.from || scope.to !== paperPages.to);
  useEffect(() => {
    const panel = root.current?.closest('[role=tabpanel]');
    if (panel) panel.scrollTop = 0;
  }, [active, grade, review, paper]);
  function reset() {
    if (grade || !answered || window.confirm('结束当前练习？尚未提交的作答会被清除。')) {
      quiz.reset();
    }
  }

  return <section ref={root} className="quiz" aria-label="课后练习">
    <div className="quiz-switch">
      <button type="button" aria-pressed={!review} onClick={() => setReview(false)}>本次练习</button>
      <button type="button" aria-pressed={review} onClick={() => setReview(true)}>错题本 · {mistakes.length}</button>
    </div>
    <p className="quiz-source">{source.title} {review ? '' : pageLabel(paperPages)}</p>
    {dirty && <div className="quiz-save">
      <span>错题有未保存的修改</span>
      <button type="button" disabled={disabled} onClick={() => void onSave()}>保存错题及工作台</button>
    </div>}
    {saveMessage && saveMessage !== '全部笔记已保存到当前浏览器' && <p role="status">{saveMessage}</p>}
    {review ? <>
      <p>仅显示本份资料的错题。重做与核对答案无需调用模型。</p>
      {!mistakes.length && <h3>这份资料还没有错题</h3>}
      {mistakes.map(item => <Review key={mistakeKey(item.question)} item={item} disabled={disabled} onPage={onPage} onForget={onForget} />)}
    </> : <>
      {error && <p role="alert">{error}</p>}
      {paper && quiz.session.nextFromLesson && <p role="status">已保留本组练习。下一组将围绕「{focus}」出题。</p>}
      {changedRange && <p role="alert">本卷使用之前的页码范围。当前选择为 {pageLabel(scope)}，请重新出题以使用新范围。</p>}
      {ownTask && <div className="quiz-busy" role="status">
        <span>{quiz.busy?.grading ? '正在判分…' : '正在出题并独立复核答案…'}</span>
        {!quiz.busy?.grading && <button type="button" onClick={quiz.stop}>停止出题</button>}
      </div>}
      {!paper && !ownTask && <div className="quiz-config">
        <h2>用几道题检验理解</h2>
        <p>只使用当前资料。交卷后查看解析和原文依据，答错的题会加入错题本。</p>
        {source.pageCount && <div className="quiz-pages">
          <label>起始页<input type="number" min={1} max={source.pageCount} value={scope.from || ''}
            onChange={e => onRange({ ...scope, from: Number(e.target.value) })} /></label>
          <label>结束页<input type="number" min={1} max={source.pageCount} value={scope.to || ''}
            onChange={e => onRange({ ...scope, to: Number(e.target.value) })} /></label>
          <span>共 {source.pageCount} 页 · 与研读同步</span>
        </div>}
        <label>考查重点（可选）<input type="text" maxLength={160} value={focus} placeholder="例如，TCP 拥塞窗口的变化"
          onChange={e => quiz.patch({ focus: e.target.value })} /></label>
        <div className="quiz-count">单选题
          {counts.map(n => <button type="button" key={n} aria-pressed={n === count} onClick={() => quiz.patch({ count: n })}>{n} 题</button>)}
        </div>
        <button className="quiz-primary" type="button" disabled={!!problem || !!quiz.busy || modelBusy || disabled}
          onClick={() => { void quiz.generate(source); }}>生成练习</button>
        {!problem && coverageWarning([source]) && <p>{coverageWarning([source])}</p>}
        {problem ? <p role="alert">{problem.replace('在“本次研读”中', '在上方').replace('展开“本次研读”', '')}</p>
          : <p>{modelBusy || quiz.busy ? '已有任务进行中，请稍后再试。' :
            '将选定范围内的文字片段发给 DeepSeek，最多调用两次。只保留有原文依据且两次答案一致的题目。'}</p>}
      </div>}
      {paper && !grade && !ownTask && <>
        {amount < count && <p>已选 {count} 题，本次有 {amount} 题通过复核。</p>}
        <p>第 {active + 1} / {amount} 题 · 已答 {answered} 题</p>
        <progress value={answered} max={amount} aria-label="答题进度" />
        <fieldset disabled={submitted} className="quiz-answer">
          <Options question={paper.questions[active]} value={answers[active]} choose={v => quiz.patch({ answers: { ...answers, [active]: v } })} />
        </fieldset>
        <div className="quiz-controls">
          <button type="button" disabled={active === 0} onClick={() => setIndex(active - 1)}>上一题</button>
          {active + 1 < amount && <button type="button" onClick={() => setIndex(active + 1)}>下一题</button>}
          <button type="button" className="quiz-primary" disabled={answered !== amount || disabled || !!quiz.busy}
            onClick={() => void quiz.submit()}>{submitted ? '重试交卷' : '交卷判分'}</button>
        </div>
        <p>试卷有效期最长 2 小时。刷新会清除试卷和未保存的作答。</p>
        <button type="button" onClick={reset}>{quiz.session.nextFromLesson ? '改练课堂内容' : '重新开始'}</button>
      </>}
      {grade && <div>
        <div className="quiz-summary">
          <strong>{Math.round(grade.correct * 100 / amount)} 分</strong>
          <span>答对 {grade.correct} / {amount} 题</span>
          <button type="button" onClick={reset}>再练一组</button>
        </div>
        <p>答案由模型生成并复核，仍可能出错。请结合下方原文判断。</p>
        {grade.questions.map((question, i) => <article key={i}>
          <h3>{i + 1}. {question.stem}</h3>
          <Explanation question={question} picked={answers[i]!} onPage={onPage} />
        </article>)}
      </div>}
    </>}
  </section>;
}
