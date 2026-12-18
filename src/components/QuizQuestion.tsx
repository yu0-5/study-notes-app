import { useId, useState } from 'react';
import { letters, mistakeKey, type Choice, type Mistake, type QuizPaper, type SolvedQuestion } from '../../shared/quiz';
type MakeCard = (question: SolvedQuestion) => void;
type PageHandler = (page: number) => void;

export function Options({ question, value, choose }: {
  question: QuizPaper['questions'][number]; value?: Choice; choose: (v: Choice) => void;
}) {
  const group = useId();
  return <fieldset className="quiz-options">
    <legend>{question.stem}</legend>
    {letters.map((key, i) => <label key={key}>
      <input type="radio" name={group} value={key} checked={value === key} onChange={() => choose(key)} />
      <span>{key}</span>{question.options[i]}
    </label>)}
  </fieldset>;
}

export function Explanation({ question, picked, onPage, onCard }: { onCard: MakeCard; question: SolvedQuestion; picked: Choice; onPage: PageHandler }) {
  const { answer, explanation, evidence, quote, options } = question;
  return <div className="quiz-detail">
    <strong className={picked === answer ? 'is-right' : 'is-wrong'}>
      {picked === answer ? '回答正确' : '回答错误 · 你选了 ' + picked + ' ' + options[letters.indexOf(picked)]}
    </strong>
    <p>正确答案 {answer} · {options[letters.indexOf(answer)]}</p>
    <p>{explanation}</p>
    <blockquote>{quote}
      {evidence.page ? <button type="button" onClick={() => onPage(evidence.page!)}>查看第 {evidence.page} 页 ↗</button>
        : <small>原文第 {evidence.lineStart}–{evidence.lineEnd} 行</small>}
    </blockquote>
    <button type="button" onClick={() => onCard(question)}>制成闪卡</button>
  </div>;
}

export function Review({ item, onPage, onForget, disabled, onCard }: {
  onCard: MakeCard;
  item: Mistake; onPage: PageHandler; onForget: (key: string) => void; disabled: boolean;
}) {
  const [picked, setPicked] = useState<Choice>();
  const [checked, setChecked] = useState(false);
  return <article>
    {checked && picked ? <>
      <h3>{item.question.stem}</h3>
      <Explanation onCard={onCard} question={item.question} picked={picked} onPage={onPage} />
      <button type="button" onClick={() => { setChecked(false); setPicked(undefined); }}>再练一次</button>
    </> : <>
      <Options question={item.question} value={picked} choose={setPicked} />
      <button type="button" disabled={!picked} onClick={() => setChecked(true)}>核对答案</button>
    </>}
    <button type="button" className="quiz-subtle" disabled={disabled} onClick={() => onForget(mistakeKey(item.question))}>
      移出错题本</button>
  </article>;
}
