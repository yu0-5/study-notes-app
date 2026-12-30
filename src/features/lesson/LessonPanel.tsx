import { lessonNote } from './lessonNote';
import { blockLabels, type MaterialBlock } from '../../../shared/blocks';
import { MarkdownPreview } from '../../components/MarkdownPreview';
import { useEffect, useRef, useState } from 'react';
import type { Evidence } from '../../../shared/agent';
import type { LessonCue } from '../../../shared/lesson';
import { coverageWarning, agentScopeError, type ScopedDocument } from '../../utils/agentInput';
import { LessonBoard } from './LessonBoard';
import { useLesson } from './useLesson';
import { boardAtSentence } from './lessonPlayback';
import { lessonSentences } from '../../../shared/lessonAudio';
import './lesson.css';

function Sources({ cue, onCitation }: { cue: LessonCue; onCitation: (evidence: Evidence, quote?:string) => void }) {
  return cue.citations.length ? <div className="lesson-sources">
    {cue.citations.map((citation, index) => {
      const evidence = citation.evidence;
      const location = evidence.page ? '第 ' + evidence.page + ' 页' : '第 ' + evidence.lineStart + ' 行';
      return <details key={evidence.evidenceId + '-' + index}>
        <summary>原文 · {evidence.title} · {location}</summary>
        <blockquote>{evidence.blockType === 'formula' && !citation.quote.includes('$')
          ? <MarkdownPreview content={'$$\n' + citation.quote + '\n$$'} />
          : <MarkdownPreview content={citation.quote} />}</blockquote>
        {evidence.page !== undefined && <button type="button" onClick={() => onCitation(evidence, citation.quote)}>在阅读器打开第 {evidence.page} 页</button>}
      </details>;
    })}
  </div> : null;
}

export default function LessonPanel({ resumeId, primaryId, scope, disabled, visible, initialGoal, onPractice,
  onCitation, onStart, focus, onBusy, onModelBusy, onRelease, onNote }: {
  resumeId?: string;
  primaryId: string;
  scope: ScopedDocument[];
  disabled: boolean;
  visible: boolean;
  initialGoal?: string;
  onPractice: (goal: string) => void;
  onCitation: (evidence: Evidence, quote?:string) => void;
  focus?: MaterialBlock;
  onBusy: (busy:boolean)=>void;
  onModelBusy?: (busy:boolean)=>void;
  onRelease: ()=>void;
  onNote: (text:string)=>boolean;
  onStart: () => void;
}) {
  const controller = useLesson(primaryId, scope, visible);
  const { lesson, displayed, presented, busy, error, playback, micState, utterance, partial, audioEnabled } = controller;
  const [editedGoal, setGoal] = useState<string>();
  const goal = editedGoal ?? (focus ? '讲解选中的' + blockLabels[focus.type] + '，' +
    (focus.type === 'formula' ? '逐步推导并解释每一步的理由。' : '说明其中的对应关系。') : initialGoal ?? '');
  const [saved, setSaved] = useState<string[]>([]);
  const [noteFailure,setNoteFailure] = useState(false);
  const followed = useRef<LessonCue | null>(null);
  const [draft, setDraft] = useState('');
  const scopeError = agentScopeError(scope);
  const open = lesson && lesson.phase !== 'completed' && lesson.phase !== 'stopped';
  const occupied = !!open || busy === 'start';
  const processing = busy === 'ask' || busy === 'answer';
  const modelBusy = busy === 'start' || processing;
  useEffect(()=>{ onBusy(occupied); return ()=>onBusy(false); },[occupied,onBusy]);
  useEffect(() => {
    onModelBusy?.(modelBusy);
    return () => onModelBusy?.(false);
  }, [modelBusy, onModelBusy]);
  useEffect(()=>{
    if (!visible) { followed.current = null; return; }
    if (!displayed || followed.current === displayed) return;
    followed.current = displayed;
    const highlight = displayed.board.find(item => item.kind === 'highlight');
    const first = displayed.citations.find(c => highlight && c.quote.includes(highlight.quote)) ?? displayed.citations[0];
    if (first?.evidence.page) onCitation(first.evidence, highlight?.quote ?? first.quote);
  },[displayed,onCitation,visible]);
  const { sentenceIndex, connection } = controller;
  const recentBoard = displayed?.board.length ? boardAtSentence(displayed, sentenceIndex)
    : presented.findLast(item => item.cue.kind === 'main' && item.cue.board.length)?.cue.board;
  const provisional = displayed && !presented.some(item => item.cue.id === displayed.id);
  const speechReady = Boolean(lesson?.cue && displayed?.id === lesson.cue.id && playback === 'idle' && !audioEnabled);
  const question = lesson?.question;
  const resumeAudio = controller.audioPaused && lesson?.cue && lesson.phase !== 'listening';

  async function submit(text: string, answer: boolean) {
    if (await controller.sendText(text, answer)) setDraft(current => current === text ? '' : current);
  }

  const startForm = !open && <form className="lesson-start" onSubmit={event => {
      event.preventDefault();
      onStart();
      void controller.begin(goal);
    }}>
      {resumeId && !lesson && <div className="lesson-controls">
        <button type="button" className="lesson-primary" disabled={disabled || occupied} onClick={() => {
          onStart(); void controller.begin('', resumeId);
        }}>从上次进度继续</button><span>使用保存的原文和讲解进度，也可以在下方重新开课。</span>
      </div>}
      {focus && <div><strong>{scope[0]?.firstPage ? '第 ' + focus.page + ' 页' : ''}选中的{blockLabels[focus.type]}</strong>
        <MarkdownPreview content={focus.type === 'formula' && !focus.text.startsWith('$')
          ? '$$\n' + focus.text + '\n$$' : focus.text} /><button type="button" onClick={onRelease} disabled={occupied}>恢复研读范围</button></div>}
      <label htmlFor="lesson-goal">你想弄懂哪个知识点？</label>
      <textarea id="lesson-goal" required maxLength={4000} rows={3} value={goal} onChange={event => setGoal(event.target.value)}
        placeholder="输入一个概念、公式或你没想通的步骤" />
      <p className="lesson-source-scope">{scope.map(item => item.title + (item.firstPage ? ' · 起始页 ' + item.firstPage : '')).join('、')}</p>
      {!scopeError && coverageWarning(scope) && <p>{coverageWarning(scope)}</p>}
      {scopeError && <p role="status">{scopeError}</p>}
      <div className="lesson-controls">
        <button type="submit" className="lesson-primary" disabled={disabled || Boolean(scopeError) || !goal.trim() || busy === 'start'}>
          {busy === 'start' ? '正在查找原文…' : '开始讲解'}
        </button>
        {busy === 'start' && <button type="button" onClick={controller.stop}>取消开课</button>}
      </div>
    </form>;
  return <section className="lesson-panel" aria-label="互动讲解">
    {lesson?.phase !== 'completed' && startForm}
    {lesson && <header className="lesson-header">
      <h2><MarkdownPreview inline content={lesson.title} /></h2>
      <p role="status">{lesson.phase === 'completed'
        ? lesson.outcome === 'understood' ? '理解检查通过' : lesson.outcome === 'skipped' ? '课堂已结束，已跳过理解检查' : '课堂已结束，建议回看补讲'
        : lesson.phase === 'stopped' ? '课堂已停止'
          : micState === 'listening' ? '正在听你说…'
          : micState === 'transcribing' ? '正在识别语音…'
            : processing ? provisional ? '正在答疑…' : '正在根据原文处理…'
              : lesson.phase === 'listening' ? '讲解已暂停'
                : lesson.phase === 'checking' ? '轮到你回答'
                  : lesson.phase === 'explaining' ? '答疑与反馈' : '第 ' + (lesson.step + 1) + ' / ' + lesson.total + ' 段'}</p>
      {lesson.limitations.length > 0 && <details className="lesson-limitations">
        <summary>资料与课堂说明</summary><ul>{lesson.limitations.map((item, index) => <li key={index}><MarkdownPreview inline content={item} /></li>)}</ul>
      </details>}
      {lesson.phase === 'completed' && <button type="button" className="lesson-primary" disabled={busy === 'start'}
        onClick={() => onPractice(focus || !controller.topic || controller.topic.length > 160 ? lesson.title : controller.topic)}>
        再练几题
      </button>}
    </header>}
    {recentBoard && <LessonBoard items={recentBoard} />}
    {displayed && <article className="lesson-cue" aria-label="当前讲解">
      <h3><MarkdownPreview inline content={displayed.title} /></h3>
      <p>{sentenceIndex === null ? <MarkdownPreview inline content={displayed.narration} />
        : lessonSentences(displayed).slice(0, sentenceIndex + 1).map((sentence, i) =>
          <span key={i} className={i === sentenceIndex && playback === 'playing' ? 'lesson-reading' : undefined}>
            <MarkdownPreview inline content={sentence} />
          </span>)}</p>
      {lesson && displayed.kind !== 'question' && <button type="button" className="material-button"
        disabled={Boolean(provisional) || saved.includes(lesson.lessonId+displayed.id)}
        onClick={()=>{
          const ok = onNote(lessonNote(displayed));
          setNoteFailure(!ok);
          if(ok) setSaved(prev=>[...prev,lesson.lessonId+displayed.id]);
        }}>{saved.includes(lesson.lessonId+displayed.id) ? '已加入笔记' : '将本段和板书加入笔记'}</button>}
      {noteFailure && <p role="alert">未能加入笔记，请检查笔记长度。</p>}
      <Sources cue={displayed} onCitation={onCitation} />
    </article>}
    {presented.length > 1 && <details className="lesson-history">
      <summary>回看本堂内容</summary>
      {presented.filter(item => item.cue.id !== displayed?.id).map(({ cue }) => <article key={cue.id}>
        <h3><MarkdownPreview inline content={cue.title} /></h3><p><MarkdownPreview inline content={cue.narration} /></p>
        {cue.board.length > 0 && <LessonBoard items={cue.board} />}
        <Sources cue={cue} onCitation={onCitation} />
      </article>)}
    </details>}
    {open && <div className="lesson-interaction">
      {connection === 'reconnecting' && <p role="status" className="lesson-media-note">正在重新连接，核对课堂进度…</p>}
      {connection === 'offline' && <p role="status" className="lesson-media-note">实时连接不可用，已切换到普通请求。</p>}
      {resumeAudio && <p role="status" className="lesson-media-note">声音已暂停。可以继续播放，或直接阅读讲稿。</p>}
      <div className="lesson-controls">
        {lesson.voice !== 'unavailable' && <>
          <button type="button" aria-pressed={audioEnabled} onClick={() => void controller.toggleAudio()}>
            {audioEnabled ? '关闭声音' : resumeAudio ? '继续播放' : '开启声音'}
          </button>
          <button type="button" aria-pressed={micState !== 'off'} onClick={() => void controller.toggleMic()}>
            {micState === 'off' ? '开启麦克风' : micState === 'opening' ? '取消麦克风请求' : '关闭麦克风'}
          </button>
        </>}
        {lesson.phase === 'listening' && !processing ? <button type="button" disabled={Boolean(busy) || micState === 'listening' || micState === 'transcribing'}
          onClick={() => void controller.act({ type: 'resume' })}>继续讲解</button>
          : <button type="button" onClick={() => void controller.act({ type: 'interrupt' })}>打断讲解</button>}
        <button type="button" onClick={controller.stop}>停止课堂</button>
      </div>
      {lesson.voice === 'demo' && <p className="lesson-media-note">离线语音使用测试音频与固定转写。</p>}
      {lesson.voice === 'windows' && <p className="lesson-media-note">Windows 本机中文语音 · 建议戴耳机插话</p>}
      {lesson.voice === 'live' && <p className="lesson-media-note">豆包语音 · 开启麦克风后，发言会发送至火山引擎识别。</p>}
      {lesson.voice === 'unavailable' && <p className="lesson-media-note">语音服务尚未配置，当前使用文字讲解。</p>}
      {playback === 'waiting' && <p role="status">正在准备这段音频…</p>}
      {playback === 'playing' && <p role="status">{controller.resumeOffset > 0
        ? '正在续播 · 从本段第 ' + controller.resumeOffset.toFixed(1) + ' 秒开始' : '正在播报'}</p>}
      {question && micState === 'on' && <p className="lesson-media-note">直接说出答案，或先说“追问”再提问，答疑后继续本题。</p>}
      {speechReady && lesson.phase !== 'listening' && lesson.cue?.kind !== 'question' &&
        <button type="button" className="lesson-primary" disabled={Boolean(busy)} onClick={() => void controller.act({ type: 'played' })}>
          {lesson.cue?.kind === 'main' ? '本段已读完' : '反馈已读完'}
        </button>}
      {question && (displayed?.kind !== 'question' || displayed.narration !== question) && <p className="lesson-question"><MarkdownPreview inline content={question} /></p>}
      {partial && <p className="lesson-utterance"><strong>实时转写</strong> {partial}</p>}
      {utterance && <p className="lesson-utterance"><strong>你的发言</strong> {utterance}
        {error && !draft && !busy && lesson.phase === 'listening' &&
          <button type="button" onClick={() => setDraft(utterance)}>填入输入框</button>}
      </p>}
      <form onSubmit={event => {
        event.preventDefault();
        void submit(draft, Boolean(question));
      }}>
        <label htmlFor="lesson-input">{question ? '回答或追问' : '向导师提问'}</label>
        <textarea id="lesson-input" rows={2} maxLength={1200} value={draft} onChange={event => setDraft(event.target.value)} />
        <div className="lesson-controls">
          <button type="submit" className="lesson-primary" disabled={!draft.trim() || busy === 'interrupt' || (Boolean(question) && Boolean(busy))}>
            {question ? '提交答案' : '发送提问'}
          </button>
          {question && <>
            <button type="button" disabled={!draft.trim() || busy === 'interrupt'} onClick={() => void submit(draft, false)}>作为追问</button>
            <button type="button" disabled={Boolean(busy)} onClick={() => void controller.act({ type: 'skip' })}>跳过检查</button>
          </>}
        </div>
      </form>
    </div>}
    {lesson?.phase === 'completed' && startForm}
    {controller.archiveWarning && <p role="alert" className="lesson-error">{controller.archiveWarning}</p>}
    {error && <p role="alert" className="lesson-error">{error}</p>}
  </section>;
}
