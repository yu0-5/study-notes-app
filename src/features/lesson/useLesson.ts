import { verifyEvidence } from '../../utils/verifyEvidence';
import type { AgentRunRequest } from '../../../shared/agent';
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { LessonAction, LessonCue, LessonSnapshot } from '../../../shared/lesson';
import { createAgentInput, type ScopedDocument } from '../../utils/agentInput';
import { lessonAction, lessonAudio, streamTranscript, startLesson, reopenLesson } from './lessonApi';
import { createLessonPlayer, isPlaybackEcho, startLessonMic } from './lessonMedia';

type Speech = {
  controller: AbortController;
  answer: boolean;
  narration: string;
  frames: ArrayBuffer[];
  ended: boolean;
  submitted?: boolean;
  stream?: ReturnType<typeof streamTranscript>;
};
type Shown = { cue: LessonCue; turn: number };
type Pending = { controller: AbortController; type: 'start' | LessonAction['action']['type'] };
const message = (error: unknown) => error instanceof Error ? error.message : '课堂暂时无法继续，请重试';
const isOpen = (lesson: LessonSnapshot) => lesson.phase !== 'completed' && lesson.phase !== 'stopped';
const audioKey = (lesson: LessonSnapshot) => JSON.stringify([lesson.lessonId, lesson.cue?.id, lesson.cue?.narration]);

// 只识别明确的求助。语音识别补出的问号和“我觉得是……吧？”不能单独决定意图。
function asksForHelp(transcript: string) {
  const text = transcript.replace(/[\s\p{P}]/gu, '').replace(/^(老师|嗯|那个)+/u, '');
  if (/^(我的答案|我回答|答案是|我的回答)/u.test(text)) return false;
  return /^(追问|我想问|我想追问|请问|为什么|怎么理解|什么意思|我没听懂|没听清|我不明白)/u.test(text)
    || /^(请|能不能|能|可以|麻烦|能否)?(给我|给个|给点|再|重新)?(提示|换个例子|换一个例子|举个例子|解释一下|讲一下|讲一遍|说一遍|读一遍)/u.test(text);
}

export function useLesson(primaryId: string, scope: ScopedDocument[], visible = true) {
  const [lesson, setLesson] = useState<LessonSnapshot | null>(null);
  const [topic, setTopic] = useState('');
  const [presented, setPresented] = useState<Shown[]>([]);
  const [displayed, setDisplayed] = useState<LessonCue | null>(null);
  const [error, setError] = useState('');
  const [utterance, setUtterance] = useState('');
  const [partial, setPartial] = useState('');
  const [busy, setBusy] = useState<Pending['type'] | null>(null);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [audioPaused, setAudioPaused] = useState(false);
  const [playback, setPlayback] = useState<'waiting' | 'playing' | 'idle'>('idle');
  const [resumeOffset, setResumeOffset] = useState(0);
  const [micState, setMicState] = useState<'off' | 'opening' | 'on' | 'listening' | 'transcribing'>('off');
  const playingText = useRef('');
  const playbackVersion = useRef(0);
  const foreground = useRef(visible);

  const snapshot = useRef<AgentRunRequest | null>(null);
  const latest = useRef<LessonSnapshot | null>(null);
  const request = useRef<Pending | null>(null);
  const player = useRef<ReturnType<typeof createLessonPlayer> | null>(null);
  const wantAudio = useRef(false);
  const microphone = useRef<AbortController | null>(null);
  const speech = useRef<Speech | null>(null);

  useLayoutEffect(() => () => {
    playbackVersion.current++;
    request.current?.controller.abort();
    speech.current?.controller.abort();
    microphone.current?.abort();
    player.current?.close();
    const current = latest.current;
    if (current && isOpen(current)) void lessonAction(current, { type: 'stop' }).catch(() => {});
    latest.current = null;
  }, []);

  function show(cue: LessonCue, turn: number) {
    setDisplayed(cue);
    setPresented(items => items.some(item => item.cue.id === cue.id) ? items : [...items, { cue, turn }]);
  }

  function silence() {
    playbackVersion.current++;
    playingText.current = '';
    player.current?.stop();
    setPlayback('idle');
  }

  function continueInText(current: LessonSnapshot, reason: unknown) {
    silence();
    wantAudio.current = false;
    setAudioEnabled(false);
    if (foreground.current && current.cue && current.phase !== 'listening') show(current.cue, current.turn);
    setError(message(reason) + '，可用文字继续。');
  }

  function cancelSpeech() {
    setPartial('');
    speech.current?.controller.abort();
    speech.current = null;
  }

  function releaseMic() {
    cancelSpeech();
    microphone.current?.abort();
    microphone.current = null;
    setMicState('off');
  }

  // Hide only the media session. A submitted question may finish while the student writes notes.
  const changeVisibility = useEffectEvent((active: boolean) => {
    if (foreground.current === active) return;
    foreground.current = active;
    const current = latest.current;
    if (!active) {
      if (wantAudio.current && current?.cue) setAudioPaused(true);
      if (speech.current && !speech.current.submitted) {
        setError('切换页面时已关闭麦克风，未完成的语音没有提交。请重新说或输入文字。');
      }
      wantAudio.current = false;
      setAudioEnabled(false);
      silence();
      releaseMic();
    } else if (current?.cue && current.phase !== 'listening' && displayed !== current.cue) {
      show(current.cue, current.turn);
    }
  });
  useLayoutEffect(() => {
    const sync = () => changeVisibility(visible && document.visibilityState !== 'hidden');
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [visible]);

  async function present(current: LessonSnapshot) {
    if (!isOpen(current)) {
      silence();
      releaseMic();
      player.current?.close();
      player.current = null;
      wantAudio.current = false;
      setAudioPaused(false);
      setAudioEnabled(false);
      return;
    }
    if (!foreground.current || !current.cue || current.phase === 'listening') return;
    const cue = current.cue;
    if (!wantAudio.current || !player.current) {
      show(cue, current.turn);
      setPlayback('idle');
      return;
    }
    const version = ++playbackVersion.current;
    const stillPlaying = () => latest.current === current && playbackVersion.current === version && wantAudio.current;
    setPlayback('waiting');
    try {
      await player.current.play(signal => lessonAudio(current, signal), (offset = 0) => {
        if (!stillPlaying()) return;
        setResumeOffset(offset);
        show(cue, current.turn);
        playingText.current = cue.narration;
        setPlayback('playing');
      }, () => {
        if (!stillPlaying()) return;
        playbackVersion.current++;
        setPlayback('idle');
        playingText.current = '';
        void act({ type: 'played' });
      }, audioKey(current));
    } catch (reason) {
      if (!stillPlaying()) return;
      continueInText(current, reason);
    }
  }

  function apply(next: LessonSnapshot, input = snapshot.current) {
    const previous = latest.current;
    if (previous && previous.lessonId === next.lessonId && previous.revision >= next.revision) return;
    if (!input || (input === snapshot.current && previous && previous.lessonId !== next.lessonId)) throw new Error('课堂归属异常');
    for (const c of next.cue?.citations ?? []) {
      verifyEvidence(input, c.evidence);
      if (c.evidenceId !== c.evidence.evidenceId || !c.evidence.text.includes(c.quote)) throw new Error('课堂引文与原文不一致');
    }
    snapshot.current = input;
    latest.current = next;
    setLesson(next);
    void present(next);
  }

  async function act(action: LessonAction['action']): Promise<LessonSnapshot | undefined> {
    const current = latest.current;
    if (!current || !isOpen(current)) return;
    const interrupting = action.type === 'interrupt' || action.type === 'stop';
    if (request.current && !interrupting) return;
    const task = { controller: new AbortController(), type: action.type };
    request.current?.controller.abort();
    request.current = task;
    setBusy(task.type);
    setError('');
    setAudioPaused(false);
    if (interrupting || action.type === 'answer' || action.type === 'skip') silence();
    try {
      let next = await lessonAction(current, action, task.controller.signal);
      // The server may have confirmed the last samples just before this stop reached it.
      if (action.type === 'interrupt' && next.phase !== 'listening' && isOpen(next) && next.revision > current.revision) {
        next = await lessonAction(next, action, task.controller.signal);
      }
      if (request.current !== task || task.controller.signal.aborted) return;
      apply(next);
      if (action.type === 'played' && next.revision > current.revision) player.current?.clearProgress?.(audioKey(current));
      return next;
    } catch (reason) {
      if (request.current !== task || task.controller.signal.aborted) return;
      if (wantAudio.current && current.cue && ['interrupt', 'played', 'answer', 'skip'].includes(action.type)) {
        continueInText(current, reason);
      } else setError(message(reason));
    } finally {
      if (request.current === task) { request.current = null; setBusy(null); }
    }
  }

  async function begin(goal: string, resumeId?: string) {
    if (request.current || (!resumeId && !goal.trim())) return false;
    const task = { controller: new AbortController(), type: 'start' as const };
    request.current = task;
    setBusy('start');
    setError('');
    setUtterance('');
    try {
      const saved = resumeId ? await reopenLesson(resumeId, task.controller.signal) : undefined;
      const input = saved?.input ?? await createAgentInput(primaryId, scope, goal, []);
      if (input.primaryDocumentId !== primaryId) throw new Error('课堂资料与当前资料不匹配');
      task.controller.signal.throwIfAborted();
      const next = saved?.lesson ?? await startLesson(input, task.controller.signal);
      if (request.current !== task || task.controller.signal.aborted) return false;
      setPresented([]);
      setDisplayed(null);
      apply(next, input);
      setTopic(input.goal);
      return true;
    } catch (reason) {
      if (request.current === task && !task.controller.signal.aborted) setError(message(reason));
      return false;
    } finally {
      if (request.current === task) { request.current = null; setBusy(null); }
    }
  }

  function startPlayer() {
    if (!player.current) player.current = createLessonPlayer();
    const current = player.current;
    return current.context.resume().then(() => current);
  }

  async function toggleAudio() {
    const current = latest.current;
    if (!foreground.current || !current || !isOpen(current)) return;
    if (wantAudio.current) {
      wantAudio.current = false;
      setAudioEnabled(false);
      silence();
      if (current.cue && current.phase !== 'listening') show(current.cue, current.turn);
      return;
    }
    const version = ++playbackVersion.current;
    try {
      await startPlayer();
      if (latest.current !== current || version !== playbackVersion.current || !foreground.current) return;
      wantAudio.current = true;
      setAudioPaused(false);
      setAudioEnabled(true);
      setError('');
      await present(current);
    } catch (reason) {
      if (version === playbackVersion.current) setError(message(reason));
    }
  }

  async function recognize(active: Speech) {
    try {
      const current = await act({ type: 'interrupt' });
      if (!current || current.phase !== 'listening' || active.controller.signal.aborted || latest.current !== current) return;
      const stream = streamTranscript(current, active.controller.signal, text => {
        if (speech.current === active && latest.current === current) setPartial(text);
      });
      active.stream = stream;
      for (const frame of active.frames.splice(0)) stream.write(frame);
      if (active.ended) stream.finish();
      const text = await stream.result;
      if (speech.current !== active || latest.current !== current) return;
      setPartial('');
      setMicState('on');
      if (!text.trim()) { setError('没听清这次提问，可以输入文字或继续讲解。'); return; }
      if (isPlaybackEcho(text, active.narration)) {
        releaseMic();
        await act({ type: 'resume' });
        if (latest.current?.lessonId === current.lessonId && isOpen(latest.current)) {
          setError('检测到讲解回声，已关闭麦克风并续讲。建议戴上耳机后再开启。');
        }
        return;
      }
      setUtterance(text);
      active.submitted = true;
      const shouldGrade = active.answer && current.question && !asksForHelp(text);
      await act({ type: shouldGrade ? 'answer' : 'ask', text });
    } catch (reason) {
      if (speech.current === active && !active.controller.signal.aborted) setError(message(reason) + '，可以输入文字或继续讲解。');
    } finally {
      if (speech.current === active) {
        setPartial('');
        speech.current = null;
        if (microphone.current) setMicState('on');
      }
    }
  }

  async function toggleMic() {
    if (!foreground.current) return;
    if (microphone.current) { releaseMic(); return; }
    const controller = new AbortController();
    microphone.current = controller;
    setMicState('opening');
    setError('');
    try {
      const audio = await startPlayer();
      controller.signal.throwIfAborted();
      await startLessonMic(audio.context, controller.signal, {
        start() {
          const current = latest.current;
          if (controller.signal.aborted || !current || !isOpen(current)) return false;
          cancelSpeech();
          setUtterance('');
          setMicState('listening');
          const active: Speech = { controller: new AbortController(), narration: playingText.current,
            answer: Boolean(current.question), frames: [], ended: false };
          speech.current = active;
          void recognize(active);
          return true;
        },
        frame(pcm) {
          const active = speech.current;
          if (controller.signal.aborted || !active || active.ended) return;
          if (active.stream) active.stream.write(pcm);
          else active.frames.push(pcm);
        },
        end() {
          const active = speech.current;
          if (controller.signal.aborted || !active) return;
          active.ended = true;
          setMicState('transcribing');
          active.stream?.finish();
        },
        lost() {
          if (controller.signal.aborted) return;
          releaseMic();
          setError('麦克风已断开，可以输入文字或重新开启麦克风。');
        },
      });
      if (!controller.signal.aborted) setMicState('on');
    } catch {
      if (controller.signal.aborted) return;
      releaseMic();
      setError('无法开启麦克风。检查浏览器权限后可重试，也可以输入文字。');
    }
  }

  async function sendText(text: string, answer: boolean) {
    const trimmed = text.trim();
    if (!trimmed || !latest.current) return false;
    cancelSpeech();
    if (microphone.current) setMicState('on');
    setUtterance(trimmed);
    if (answer && latest.current.question) return Boolean(await act({ type: 'answer', text: trimmed }));
    const next = await act({ type: 'interrupt' });
    if (!next || next.phase !== 'listening') return false;
    return Boolean(await act({ type: 'ask', text: trimmed }));
  }

  function stop() {
    releaseMic();
    wantAudio.current = false;
    setAudioEnabled(false);
    player.current?.close();
    player.current = null;
    if (request.current?.type === 'start') {
      request.current.controller.abort();
      request.current = null;
      setBusy(null);
    }
    void act({ type: 'stop' });
  }

  return { lesson, topic, presented, displayed, error, utterance, partial, busy, audioEnabled, audioPaused, playback, resumeOffset, micState, begin, toggleAudio,
    toggleMic, sendText, stop, act };
}
