import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { isDeepStrictEqual } from 'node:util';
import { ToolError } from '../agent/corpus.js';
import { planSchema, replySchema, gradeSchema, type LessonAction, type LessonCue, type LessonReply,
  type LessonSnapshot, type Plan } from '../../shared/lesson.js';
import type { Evidence } from '../../shared/agent.js';
import { foldRadicals, type Corpus } from '../agent/corpus.js';
import { abortable } from '../agent/runtime.js';
import { resolveCitation } from '../agent/tools.js';
import type { LessonModel } from './model.js';

type Phase = LessonSnapshot['phase'];
type Check = Plan['check'];
type ReturnTo = 'main' | 'question' | 'nextQuestion' | 'finish';

export type LessonState = {
  goal: string;
  primaryDocumentId: string;
  title: string;
  phase: Phase;
  turn: number;
  step: number;
  lastPlayedId: string | null;
  current: LessonCue | null;
  segments: LessonCue[];
  check: Check | null;
  checkNumber: number;
  returnTo: ReturnTo;
  evidence: Evidence[];
  weakMatch: boolean;
  limitations: string[];
  outcome: LessonSnapshot['outcome'];
  latestAnswer: LessonSnapshot['latestAnswer'];
  lastReview?: { question: string; feedback: string };
  history: { question: string; answer: string }[];
};

export class LessonConflict extends Error {}

const state = Annotation.Root({
  lesson: Annotation<LessonState>(),
  action: Annotation<LessonAction['action'] | { type: 'prepare' }>(),
});

export function collectEvidence(corpus: Corpus, goal: string, primaryDocumentId: string) {
  const matches = corpus.search(Array.from(goal).slice(0, 240).join(''), undefined, 4);
  const doc = corpus.documents.find(d => d.id === primaryDocumentId);
  const focus = doc?.focusBlock;
  const pinned = focus ? corpus.readBlocks(primaryDocumentId, { blockId: focus }).entries.map(e => e.evidence) : [];
  const local: Evidence[] = [];
  if (focus && pinned.length < 4) {
    const selected = corpus.blocks.find(b => b.documentId === primaryDocumentId && b.id === focus)!;
    const page = corpus.blocks.filter(b => b.documentId === primaryDocumentId && b.page === selected.page);
    const linked = page.filter(b => b.type === 'annotation' && b.target === selected.start).slice(0, 2);
    // 默认开课目标没有学科关键词。只向两侧读到相邻标题，避免把下一节的定义配给本式。
    const index = page.indexOf(selected);
    const nearby: typeof page = [];
    for (const direction of [-1, 1]) {
      for (let i = index + direction; page[i] && page[i].type !== 'heading'; i += direction) {
        if (page[i].type === 'text' || page[i].type === 'table') {
          nearby.push(page[i]);
          break;
        }
      }
    }
    for (const block of [...linked, ...nearby]) {
      if (pinned.length + local.length >= 4) break;
      const parts = corpus.readBlocks(primaryDocumentId, { page: block.page, blockId: block.id }).entries;
      local.push(parts[block.end <= selected.start ? parts.length - 1 : 0].evidence);
    }
  }
  const chunks = matches.length || focus ? matches.map(match => match.chunkId)
    : corpus.outline(primaryDocumentId).items.filter(item => item.chunkCount > 0).slice(0, 3)
      .flatMap(item => corpus.section(item.sectionId, 0).passages.slice(0, 1).map(passage => passage.chunkId));
  const remaining = Math.max(0, 4 - pinned.length - local.length);
  const evidence = Array.from(new Map(pinned.concat(local, chunks.slice(0, remaining).flatMap(id => corpus.passage(id, 0)))
    .map(passage => [passage.evidenceId, passage])).values()).slice(0, 4);
  if (!evidence.length) throw new Error('所选范围没有可用于课堂的原文，请调整资料或页码');
  return { evidence, weakMatch: matches.length === 0 && !pinned.length };
}

// A PDF may encode a common Han character as a single Kangxi radical. Recover
// the exact source substring without changing mathematical symbols or offsets.
function makeCue(corpus: Corpus, id: string, kind: LessonCue['kind'], input: LessonReply): LessonCue {
  const citations = input.citations.map(citation => {
    const evidence = corpus.read.get(citation.evidenceId);
    if (evidence?.page && !evidence.text.includes(citation.quote)) {
      const start = foldRadicals(evidence.text).indexOf(foldRadicals(citation.quote));
      if (start >= 0) {
        return resolveCitation(corpus, { ...citation, quote: evidence.text.slice(start, start + citation.quote.length) });
      }
    }
    return resolveCitation(corpus, citation);
  });
  for (const item of input.board) {
    if (item.kind === 'highlight' && !citations.some(c => c.quote.includes(item.quote))) {
      throw new ToolError('INVALID_CITATION','高亮必须逐字取自本段 citations 引句');
    }
  }
  return { ...input, id, kind, citations };
}

// 保留板书的次序和连线，省去布局坐标。长表格或推导只保留完整的行。
function boardLines(item: LessonCue['board'][number]) {
  switch (item.kind) {
    case 'note': return [];
    case 'formula': return [item.latex];
    case 'highlight': return [item.quote];
    case 'derivation': return item.steps.map((step, i) => `${i + 1}. ${step.latex}（${step.reason}）`);
    case 'table': return [item.headers, ...item.rows].map(row => row.join(' | '));
    case 'relations': {
      const labels = new Map(item.nodes.map(node => [node.id, node.label]));
      return item.edges.map(edge => labels.get(edge.from) + ' → ' + labels.get(edge.to));
    }
  }
}

function boardContext(board: LessonCue['board']) {
  const omitted = '\n[省略]';
  let available = 1800;
  return board.map((item, index) => {
    const limit = Math.floor(available / (board.length - index));
    let text = item.label;
    for (const line of boardLines(item)) {
      if (text.length + line.length + 1 > limit - omitted.length) {
        text += omitted;
        break;
      }
      text += '\n' + line;
    }
    available -= text.length;
    return text;
  });
}

// 旧存档在补讲期间已经把下一题写入 check，但学生尚未看到它。
function discussionTarget(lesson: LessonState): ReturnTo {
  return lesson.returnTo === 'question' && lesson.current?.kind === 'feedback' ? 'nextQuestion' : lesson.returnTo;
}

function returnToLesson(lesson: LessonState): LessonState {
  if (lesson.returnTo === 'finish') return { ...lesson, phase: 'completed', current: null };
  if ((lesson.returnTo === 'question' || lesson.returnTo === 'nextQuestion') && lesson.check) {
    return { ...lesson, phase: 'checking', returnTo: 'question', current: { id: 'check-' + lesson.checkNumber, kind: 'question',
      title: '理解检查', narration: lesson.check.prompt, board: [], citations: [] } };
  }
  return { ...lesson, phase: 'presenting', current: lesson.segments[lesson.step] };
}

export function initialLesson(goal: string, primaryDocumentId: string): LessonState {
  return { goal, primaryDocumentId, title: '', phase: 'presenting', turn: 1, step: 0, lastPlayedId: null, current: null,
    segments: [], check: null, checkNumber: 0, returnTo: 'main', evidence: [], weakMatch: false,
    limitations: [], outcome: null, latestAnswer: null, history: [] };
}

export type InterruptedReply = { question: string; answer: string; board: LessonCue['board'] };

export function createLessonGraph(corpus: Corpus, model: LessonModel, signal: AbortSignal,
  withModel: <T>(run: () => Promise<T>) => Promise<T>, onSentence?: (cue: LessonCue) => void,
  interrupted?: InterruptedReply) {
  const verify = async <T>(operation: (correction?: string) => Promise<T>, canRetry = () => true) => withModel(async () => {
    let correction: string | undefined;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try { return await operation(correction); }
      catch (error) {
        signal.throwIfAborted();
        if (attempt > 0 || !canRetry() || !(error instanceof Error) || !['ToolError', 'ZodError', 'SyntaxError'].includes(error.constructor.name)) throw error;
        correction = error.message.slice(0, 700);
      }
    }
  });

  const discussion = (lesson: LessonState, question: string) => {
    const main = lesson.segments[lesson.step];
    const activeCheck = discussionTarget(lesson) === 'question' ? lesson.check?.prompt : undefined;
    return {
      goal: lesson.goal, weakMatch: lesson.weakMatch, question, history: lesson.history,
      current: lesson.current?.narration ?? activeCheck ?? main.narration,
      mainStep: { number: lesson.step + 1, title: main.title, narration: main.narration, board: boardContext(main.board) },
      currentBoard: lesson.current && lesson.current.kind !== 'main' ? boardContext(lesson.current.board) : [],
      activeCheck,
      lastReview: lesson.lastReview && lesson.latestAnswer
        ? { ...lesson.lastReview, answer: lesson.latestAnswer.text } : undefined,
      evidence: [...new Map(lesson.evidence.concat(corpus.search(question, undefined, 2)
        .flatMap(match => corpus.passage(match.chunkId, 0))).map(item => [item.evidenceId, item])).values()].slice(0, 6),
    };
  };

  return new StateGraph(state)
    .addNode('retrieve', ({ lesson }) => ({ lesson: { ...lesson, ...collectEvidence(corpus, lesson.goal, lesson.primaryDocumentId) } }))
    .addNode('plan', async ({ lesson }) => {
      const { plan, segments } = await verify(async (correction) => {
        const plan = planSchema.parse(await abortable(model.plan({ goal: lesson.goal, evidence: lesson.evidence,
          weakMatch: lesson.weakMatch, correction }, signal), signal));
        const segments = plan.segments.map((segment, i) => makeCue(corpus, 'main-' + (i + 1), 'main', segment));
        return { plan, segments };
      });
      return { lesson: { ...lesson, title: plan.title, segments, current: segments[0], check: plan.check,
        limitations: [...plan.limitations, ...(lesson.weakMatch ? ['学习目标与原文的关键词匹配较弱，课堂依据仅覆盖所列引用。'] : [])] } };
    })
    .addNode('playback_confirmed', ({ lesson }) => {
      const current = lesson.current;
      if (!current) throw new LessonConflict('课堂没有等待确认的讲解段落');
      const played = { ...lesson, lastPlayedId: current.id };
      if (current.kind === 'question') return { lesson: { ...played, current: null } };
      if (current.kind !== 'main') return { lesson: returnToLesson(played) };
      if (lesson.step + 1 < lesson.segments.length) {
        return { lesson: returnToLesson({ ...played, step: lesson.step + 1 }) };
      }
      return { lesson: returnToLesson({ ...played, returnTo: 'question', checkNumber: 1 }) };
    })
    .addNode('interrupt', ({ lesson }) => ({ lesson: { ...lesson, phase: 'listening' as const, turn: lesson.turn + 1 } }))
    .addNode('answer_question', async ({ lesson, action }) => {
      if (action.type !== 'ask') throw new LessonConflict('缺少提问');
      const turn = lesson.turn + 1;
      const input = discussion(lesson, action.text);
      if (interrupted) {
        input.current = interrupted.answer;
        input.currentBoard = boardContext(interrupted.board);
        input.history = [...input.history, { question: interrupted.question, answer: interrupted.answer }].slice(-4);
      }
      const id = 'reply-' + turn;
      const published: LessonCue[] = [];
      // 已经播出的句子无法撤回。仅在本次尝试尚未发出任何内容时允许修正重试。
      const cue = await verify(async correction => {
        let closed = false;
        const publish = onSentence && ((sentence: LessonReply) => {
          if (closed || signal.aborted) return;
          if (published.length >= 3) throw new Error('流式答疑超过三句');
          const part = makeCue(corpus, id, 'reply', replySchema.parse(sentence));
          published.push(part);
          onSentence(part);
        });
        try {
          const result = await abortable(model.reply({ ...input, correction }, signal, publish), signal);
          const final = makeCue(corpus, id, 'reply', replySchema.parse(result));
          if (published.length) {
            const parts = published.map(p => p.narration);
            if (parts.join('') !== final.narration || !isDeepStrictEqual(published.flatMap(p => p.board), final.board)) {
              throw new Error('已播放的答疑内容与终稿不一致');
            }
            final.speechParts = parts;
          }
          return final;
        } finally { closed = true; }
      }, () => !published.length);
      return { lesson: { ...lesson, phase: 'explaining' as const, current: cue, turn,
        returnTo: discussionTarget(lesson),
        history: [...lesson.history, { question: action.text, answer: cue.narration }].slice(-4) } };
    })
    .addNode('check_answer', async ({ lesson, action }) => {
      if (!lesson.check || action.type !== 'answer') throw new LessonConflict('当前没有待答的理解检查');
      const turn = lesson.turn + 1;
      const input = { ...discussion(lesson, lesson.check.prompt), criterion: lesson.check.criterion, answer: action.text };
      const { grade, cue } = await verify(async correction => {
        const grade = gradeSchema.parse(await abortable(model.grade({ ...input, correction }, signal), signal));
        return { grade, cue: makeCue(corpus, 'feedback-' + turn, 'feedback', grade.feedback) };
      });
      const finished = grade.verdict === 'understood' || lesson.checkNumber >= 3;
      return { lesson: { ...lesson, turn, phase: 'explaining' as const, current: cue,
        latestAnswer: { text: action.text, verdict: grade.verdict },
        lastReview: { question: lesson.check.prompt, feedback: cue.narration },
        outcome: finished ? grade.verdict === 'understood' ? 'understood' as const : 'needs_practice' as const : null,
        returnTo: finished ? 'finish' as const : 'nextQuestion' as const,
        check: finished ? lesson.check : grade.nextCheck,
        checkNumber: finished ? lesson.checkNumber : lesson.checkNumber + 1 } };
    })
    .addNode('resume', ({ lesson }) => {
      const resumed = { ...lesson, turn: lesson.turn + 1 };
      if (lesson.current?.kind === 'feedback' || lesson.current?.kind === 'reply') {
        return { lesson: { ...resumed, phase: 'explaining' as const } };
      }
      return { lesson: returnToLesson(resumed) };
    })
    .addNode('close', ({ lesson, action }) => ({ lesson: { ...lesson, turn: lesson.turn + 1, current: null,
      phase: action.type === 'skip' ? 'completed' as const : 'stopped' as const,
      outcome: action.type === 'skip' ? 'skipped' as const : lesson.outcome } }))
    .addConditionalEdges(START, ({ action }) => ({
      prepare: 'retrieve', played: 'playback_confirmed', interrupt: 'interrupt', ask: 'answer_question',
      answer: 'check_answer', resume: 'resume', skip: 'close', stop: 'close',
    } as const)[action.type], ['retrieve', 'playback_confirmed', 'interrupt', 'answer_question', 'check_answer', 'resume', 'close'])
    .addEdge('retrieve', 'plan')
    .addEdge('plan', END)
    .addEdge('playback_confirmed', END)
    .addEdge('interrupt', END)
    .addEdge('answer_question', END)
    .addEdge('check_answer', END)
    .addEdge('resume', END)
    .addEdge('close', END)
    .compile();
}
