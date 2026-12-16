import { dailyLimits, MAX_PLAN_DAYS, UNIT_MINUTES, type PlanUnit, type StudyPlan } from '../../shared/plan';
import { PAGE_BREAK } from '../../shared/pdf';
import { AGENT_LIMITS, pointCount } from '../../shared/agent';
import type { StudyDocument } from '../types/document';

export type Selection = {
  documentId: string;
  level: 'new' | 'familiar' | 'review';
  pages?: { from: number; to: number };
};
export type Schedule = Pick<StudyPlan, 'deadline' | 'dailyMinutes'>;
export type Preview = { error: string; plan?: never } | { plan: StudyPlan; error?: never };

export function localDay(now = new Date()) {
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

// 日期取用户本地日历，计算跨度只使用 UTC 零点，避免夏令时改变天数。
export function addDays(day: string, count: number) {
  return new Date(Date.parse(day) + count * 86400000).toISOString().slice(0, 10);
}

export function pageLabel(pages?: Selection['pages']) {
  if (!pages) return '';
  return '第 ' + (pages.from === pages.to ? pages.from : pages.from + '–' + pages.to) + ' 页';
}

function schedule(input: StudyPlan, today: string): Preview {
  const { deadline, dailyMinutes, units } = input;
  const days = (Date.parse(deadline) - Date.parse(today)) / 86400000 + 1;
  if (!Number.isInteger(days) || days < 1 || days > MAX_PLAN_DAYS || addDays(today, days - 1) !== deadline) {
    return { error: '请选择今天起 90 天内的有效截止日期。' };
  }
  if (!dailyLimits.some(n => n === dailyMinutes)) return { error: '请选择每日学习时长。' };
  const doneToday = units.filter(u => u.completedOn === today).length;
  const remaining = units.filter(u => !u.completedOn).length;
  const perDay = dailyMinutes / UNIT_MINUTES;
  const todayFree = Math.max(0, perDay - doneToday);
  const available = todayFree + (days - 1) * perDay;
  if (remaining > available) {
    return { error: '还需 ' + remaining * UNIT_MINUTES + ' 分钟，截止前只能安排 ' + available * UNIT_MINUTES +
      ' 分钟。请增加每日时长、延后截止日或缩小资料范围。' };
  }
  // 按比例分配到不同的空闲时段，首尾落在首个可用日和截止日。
  let index = 0;
  const scheduled = units.map(unit => {
    if (unit.completedOn) return unit;
    const slot = remaining === 1 ? 0 : Math.floor(index++ * (available - 1) / (remaining - 1));
    const offset = slot < todayFree ? 0 : 1 + Math.floor((slot - todayFree) / perDay);
    return { ...unit, day: addDays(today, offset) };
  });
  return { plan: { ...input, units: scheduled } };
}

export function buildPlan(input: Schedule & { goal: string; selections: Selection[] },
  documents: StudyDocument[], today: string): Preview {
  const goal = input.goal.trim();
  if (!goal || goal.length > 100) return { error: '请填写 1 到 100 字的学习目标。' };
  const ids = new Set(input.selections.map(s => s.documentId));
  if (!ids.size || ids.size > 5 || ids.size !== input.selections.length) return { error: '请选择 1 到 5 份不同的学习资料。' };
  const units: PlanUnit[] = [];
  for (const choice of input.selections) {
    const doc = documents.find(d => d.id === choice.documentId);
    if (!doc) return { error: '资料已删除，请重新选择。' };
    const blocks: Selection['pages'][] = [];
    if (doc.format === 'pdf') {
      const pages = doc.content.split(PAGE_BREAK);
      const { from, to } = choice.pages ?? { from: 1, to: pages.length };
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > pages.length || from > to) {
        return { error: '请检查《' + doc.title + '》的起止页码。' };
      }
      // 逐页累计，保留物理页码。整组无文字时跳过，单页超限时明确报告。
      let start = from;
      let size = 0;
      let readable = false;
      for (let n = from; n <= to; n++) {
        const page = pages[n - 1];
        const points = pointCount(page);
        if (points > AGENT_LIMITS.source) return { error: '第 ' + n + ' 页文字超过研读上限，请缩小范围或拆分原件。' };
        if (n - start === 5 || (n > start && size + 1 + points > AGENT_LIMITS.source)) {
          if (readable) blocks.push({ from: start, to: n - 1 });
          start = n; size = 0; readable = false;
        }
        size += points + Number(n > start);
        readable ||= Boolean(page.trim());
      }
      if (readable) blocks.push({ from: start, to });
    } else if (doc.content.trim()) {
      if (pointCount(doc.content) > AGENT_LIMITS.source) return { error: '《' + doc.title + '》超过 5 万字符，请分成较小的文本资料。' };
      blocks.push(undefined);
    }
    if (!blocks.length) return { error: '《' + doc.title + '》所选范围没有可研读文字。' };
    for (const pages of blocks) {
      const add = (stage: PlanUnit['stage']) => units.push({
        id: JSON.stringify([doc.id, pages?.from, pages?.to, stage]), documentId: doc.id, pages, stage, day: today,
      });
      if (choice.level === 'new') add('learn');
      if (choice.level !== 'review') add('apply');
      add('recall');
    }
  }
  return schedule({ goal, start: today, deadline: input.deadline, dailyMinutes: input.dailyMinutes, units }, today);
}

export function replan(plan: StudyPlan, options: Schedule, today: string): Preview {
  return schedule({ ...plan, dailyMinutes: options.dailyMinutes, deadline: options.deadline }, today);
}

export function removePlanSource(plan: StudyPlan | undefined, id: string) {
  if (!plan) return;
  const units = plan.units.filter(u => u.documentId !== id);
  return units.length ? { ...plan, units } : undefined;
}
