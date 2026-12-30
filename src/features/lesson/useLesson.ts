import { verifyEvidence } from '../../utils/verifyEvidence';
import type { AgentRunRequest } from '../../../shared/agent';
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { LessonAction, LessonCue, LessonSnapshot } from '../../../shared/lesson';
import { createAgentInput, type ScopedDocument } from '../../utils/agentInput';
import { lessonAction, lessonAudio, streamTranscript, startLesson, reopenLesson } from './lessonApi';
import { createLessonPlayer, isPlaybackEcho, startLessonMic } from './lessonMedia';
import { createLiveClass, type Connection, type LiveClass } from './liveClass';
import { createReplyFeed } from './lessonPlayback';
import { lessonSentences } from '../../../shared/lessonAudio';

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
type Pending = { controller: AbortController; type: 'start' | LessonAction['action']['type'];
  preview?: { actionId: string; index: number } };
const message = (error: unknown) => error instanceof Error ? error.message : '课堂暂时无法继续，请重试';
const isOpen = (lesson: LessonSnapshot) => lesson.phase !== 'completed' && lesson.phase !== 'stopped';
const audioKey = (lesson: LessonSnapshot) => JSON.stringify([lesson.lessonId, lesson.cue?.id,
  lesson.cue?.speechParts?.[0] ?? lesson.cue?.narration]);

function verifyCue(input: AgentRunRequest, cue: LessonCue | null) {
  for (const c of cue?.citations ?? []) {
    verifyEvidence(input, c.evidence);
    if (c.evidenceId !== c.evidence.evidenceId || !c.evidence.text.includes(c.quote)) throw new Error('课堂引文与原文不一致');
  }
}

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
  const [sentenceIndex, setSentenceIndex] = useState<number | null>(null);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [archiveWarning, setArchiveWarning] = useState('');
  const live = useRef<LiveClass | null>(null);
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
    live.current?.close();
    const current = latest.current;
    if (current && isOpen(current)) void lessonAction(current, { type: 'stop' }).catch(() => {});
    latest.current = null;
  }, []);

  function show(cue: LessonCue, turn: number, index: number | null = null) {
    setSentenceIndex(index);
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

  async function present(current: LessonSnapshot, feed?: ReturnType<typeof createReplyFeed>) {
    if (!isOpen(current)) {
      silence();
      live.current?.close();
      live.current = null;
      setConnection(null);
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
    const stillPlaying = () => latest.current?.lessonId === current.lessonId &&
      playbackVersion.current === version && wantAudio.current && foreground.current;
    setPlayback('waiting');
    try {
      const ended = () => {
        if (!stillPlaying() || latest.current?.turn !== current.turn || latest.current.cue?.id !== cue.id) return;
        playbackVersion.current++;
        setPlayback('idle');
        playingText.current = '';
        void act({ type: 'played' });
      };
      const channel = live.current;
      if (channel?.ready() && player.current.playStream) {
        let started = false;
        await player.current.playStream(
          (index, signal, receive) => channel.audio(current.turn, cue.id, index, signal, receive),
          feed?.available ?? lessonSentences(cue).length,
          (index, offset) => {
            if (!stillPlaying()) return;
            if (!started) setResumeOffset(offset);
            started = true;
            const committed = latest.current?.turn === current.turn ? latest.current.cue : null;
            if (committed) show(committed, current.turn, index);
            else if (feed) {
              if (request.current?.type === 'ask') request.current.preview = { actionId: feed.actionId, index };
              setDisplayed(feed.preview(index));
              setSentenceIndex(index);
            }
            playingText.current = feed?.text(index) ?? lessonSentences(cue)[index];
            setPlayback('playing');
          }, ended, audioKey(current));
      } else {
        await player.current.play(signal => lessonAudio(current, signal), (offset = 0) => {
          if (!stillPlaying()) return;
          setResumeOffset(offset);
          show(cue, current.turn);
          playingText.current = cue.narration;
          setPlayback('playing');
        }, ended, audioKey(current));
      }
    } catch (reason) {
      if (!stillPlaying()) return;
      continueInText(latest.current ?? current, reason);
    }
  }

  function apply(next: LessonSnapshot, input = snapshot.current, preplaying = false) {
    const previous = latest.current;
    if (previous && previous.lessonId === next.lessonId && previous.revision >= next.revision) return;
    if (!input || (input === snapshot.current && previous && previous.lessonId !== next.lessonId)) throw new Error('课堂归属异常');
    verifyCue(input, next.cue);
    snapshot.current = input;
    latest.current = next;
    setLesson(next);
    if (preplaying && next.cue) {
      const cue = next.cue;
      setDisplayed(shown => shown?.id === cue.id ? cue : shown);
      setPresented(items => [...items, { cue, turn: next.turn }]);
    } else void present(next);
  }

  function connect(current: LessonSnapshot) {
    live.current?.close();
    live.current = null;
    setConnection(null);
    if (!current.realtime || !isOpen(current)) return;
    const active = () => latest.current?.lessonId === current.lessonId;
    live.current = createLiveClass(current.lessonId, next => {
      if (!active() || !latest.current || next.revision <= latest.current.revision) return;
      silence();
      apply(next);
    }, status => {
      if (!active()) return;
      setConnection(status);
      if (status !== 'reconnecting') return;
      if (wantAudio.current) {
        wantAudio.current = false;
        setAudioEnabled(false);
        setAudioPaused(true);
        silence();
        const last = latest.current;
        if (last?.cue && last.phase !== 'listening') show(last.cue, last.turn);
      }
      if (microphone.current) {
        releaseMic();
        setError('连接中断，麦克风已关闭。请确认课堂进度后再发言。');
      }
    }, setArchiveWarning);
  }

  async function act(action: LessonAction['action']): Promise<LessonSnapshot | undefined> {
    const current = latest.current;
    if (!current || !isOpen(current)) return;
    const interrupting = action.type === 'interrupt' || action.type === 'stop';
    if (request.current && !interrupting) return;
    if (action.type === 'interrupt' && request.current?.preview) {
      action = { type: 'interrupt', preview: request.current.preview };
    }
    const task: Pending = { controller: new AbortController(), type: action.type };
    request.current?.controller.abort();
    request.current = task;
    setBusy(task.type);
    setError('');
    setAudioPaused(false);
    if (interrupting || action.type === 'answer' || action.type === 'skip') silence();
    const channel = live.current;
    let feed: ReturnType<typeof createReplyFeed> | undefined;
    let previewVersion: number | undefined;
    let previewKey: string | undefined;
    const preplaying = () => previewVersion === playbackVersion.current && wantAudio.current;
    const send = (state: LessonSnapshot) => channel?.ready()
      ? channel.command(state, action, task.controller.signal, (cue, turn, index, actionId) => {
        if (request.current !== task || latest.current !== state) return;
        if (!snapshot.current || action.type !== 'ask' || turn !== state.turn + 1) throw new Error('答疑回合不匹配');
        verifyCue(snapshot.current, cue);
        feed ??= createReplyFeed(actionId);
        const preview = feed.push(cue, index);
        if (!foreground.current) return;
        if (!index && wantAudio.current && player.current?.playStream) {
          const pending: LessonSnapshot = { ...state, cue: preview, turn, phase: 'explaining' };
          previewKey = audioKey(pending);
          void present(pending, feed);
          previewVersion = playbackVersion.current;
        }
        if (!preplaying()) {
          task.preview = { actionId, index };
          setSentenceIndex(null);
          setDisplayed(preview);
        }
      })
      : lessonAction(state, action, task.controller.signal);
    try {
      let next = await send(current);
      // The server may have confirmed the last samples just before this stop reached it.
      if (action.type === 'interrupt' && next.phase !== 'listening' && isOpen(next) && next.revision > current.revision) {
        next = await send(next);
      }
      if (request.current !== task || task.controller.signal.aborted) return;
      if (feed && (next.turn !== current.turn + 1 || !feed.matches(next.cue))) throw new Error('答疑分句与完整讲稿不匹配');
      apply(next, snapshot.current, preplaying());
      feed?.finish();
      previewKey = undefined;
      if (action.type === 'played' && next.revision > current.revision) player.current?.clearProgress?.(audioKey(current));
      return next;
    } catch (reason) {
      if (request.current !== task || task.controller.signal.aborted) return;
      if (feed) {
        silence();
        setDisplayed(current.cue);
        setSentenceIndex(null);
      }
      if (wantAudio.current && current.cue && ['interrupt', 'played', 'answer', 'skip'].includes(action.type)) {
        continueInText(current, reason);
      } else setError(message(reason));
    } finally {
      if (previewKey) player.current?.discard?.(previewKey);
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
      setArchiveWarning('');
      setDisplayed(null);
      setSentenceIndex(null);
      apply(next, input);
      connect(next);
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
      const transcribe = live.current?.ready() ? live.current.transcript : streamTranscript;
      const stream = transcribe(current, active.controller.signal, text => {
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

  return { lesson, topic, presented, displayed, error, utterance, partial, busy, audioEnabled, audioPaused, playback, resumeOffset, micState, begin, toggleAudio, connection, sentenceIndex,
    archiveWarning, toggleMic, sendText, stop, act };
}
