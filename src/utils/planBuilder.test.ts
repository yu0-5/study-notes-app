import { expect, it } from 'vitest';
import { planSchema, type StudyPlan } from '../../shared/plan';
import { buildPlan, replan, removePlanSource, addDays, localDay } from './planBuilder';
import type { StudyDocument } from '../types/document';

const today = '2026-12-16';
const pdf: StudyDocument = {
  id: 'slides', title: '讲义', projectId: 'p', format: 'pdf',
  content: Array.from({ length: 12 }, (_, n) => '第' + (n + 1) + '页').join('\f'),
};
const text: StudyDocument = { ...pdf, id: 'book', format: 'text', content: '正文' };
const choice = { documentId: pdf.id, level: 'new' as const };
const settings = { goal: '   备考   ', deadline: addDays(today, 13), dailyMinutes: 30 as const, selections: [choice] };
const plan = buildPlan(settings, [pdf], today).plan!;

it('按本地日历跨月、跨年并处理闰日', () => {
  expect(localDay(new Date(2026, 0, 2, 0, 1))).toBe('2026-01-02');
  expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
});

it.each(['', '2026-12-15', '2026-12-40', '2027-02-29', addDays(today, 90)])('拒绝不合法截止日 %s', deadline => {
  expect(buildPlan({ ...settings, deadline }, [pdf], today).error).toContain('日期');
});

it('14 天计划覆盖所选页面，按物理页分组且任务 ID 唯一', () => {
  expect(planSchema.parse(plan).goal).toBe('备考');
  expect(plan.units).toHaveLength(9);
  expect(plan.units.filter(u => u.stage === 'learn').map(u => u.pages)).toEqual([
    { from: 1, to: 5 }, { from: 6, to: 10 }, { from: 11, to: 12 },
  ]);
  expect(plan.units[0].day).toBe(today);
  expect(plan.units.at(-1)?.day).toBe(settings.deadline);
  expect(new Set(plan.units.map(u => u.id)).size).toBe(9);
});

it.each([15, 30, 45, 60, 90, 120] as const)('每日至多 %i 分钟，任务保持顺序', dailyMinutes => {
  const units = buildPlan({ ...settings, dailyMinutes }, [pdf], today).plan!.units;
  const days = units.map(u => u.day);
  expect(days).toEqual([...days].sort());
  for (const day of new Set(days)) expect(days.filter(d => d === day).length * 15).toBeLessThanOrEqual(dailyMinutes);
});

it('容量不够时提示缺口，恰好可排时允许同日完成', () => {
  const input = { ...settings, deadline: today, selections: [{ ...choice, documentId: text.id }] };
  expect(buildPlan(input, [text], today).error).toMatch(/45 分钟.*30 分钟/);
  expect(buildPlan({ ...input, dailyMinutes: 45 }, [text], today).plan?.units).toHaveLength(3);
});

it('按熟悉程度保留练习和自测，限制到选定物理页', () => {
  const selections = [{ ...choice, level: 'familiar' as const, pages: { from: 4, to: 5 } },
    { documentId: text.id, level: 'review' as const }];
  const result = buildPlan({ ...settings, selections }, [pdf, text], today).plan!;
  expect(result.units.map(u => u.stage)).toEqual(['apply', 'recall', 'recall']);
  expect(result.units[0].pages).toEqual({ from: 4, to: 5 });
  expect(removePlanSource(result, pdf.id)?.units).toEqual(result.units.slice(-1));
  expect(removePlanSource(plan, pdf.id)).toBeUndefined();
});

it.each([{ from: 0, to: 1 }, { from: 5, to: 4 }, { from: 1, to: 13 }, { from: 1.2, to: 3 }])('拒绝越界和非法页码', pages => {
  expect(buildPlan({ ...settings, selections: [{ ...choice, pages }] }, [pdf], today).error).toContain('页码');
});

it('空白页不造成后续页码偏移，单页过长不可执行', () => {
  expect(buildPlan(settings, [{ ...pdf, content: '\f\f\f\f\f正文' }], today).plan?.units[0].pages?.from).toBe(6);
  expect(buildPlan(settings, [{ ...pdf, content: '\f\f' }], today).error).toContain('文字');
  expect(buildPlan(settings, [{ ...pdf, content: '字'.repeat(50001) }], today).error).toContain('上限');
  const large = buildPlan(settings, [{ ...pdf, content: '字'.repeat(50000) + '\f正文' }], today);
  expect(large.plan?.units).toHaveLength(6);
});

it('排期拒绝空白目标、重复、缺失与空资料', () => {
  expect(buildPlan({ ...settings, goal: '  ' }, [pdf], today).error).toContain('目标');
  expect(buildPlan({ ...settings, selections: [choice, choice] }, [pdf], today).error).toContain('不同');
  expect(buildPlan(settings, [], today).error).toContain('删除');
  expect(buildPlan({ ...settings, selections: [] }, [pdf], today).error).toContain('选择');
});

it('漏学重排只更新未完成单元，已完成任务占用今天的容量', () => {
  const later = addDays(today, 3);
  const previous: StudyPlan = structuredClone(plan);
  previous.units[0].completedOn = later;
  const updated = replan(previous, { deadline: plan.deadline, dailyMinutes: 15 }, later).plan!;
  expect(updated.units[0]).toEqual(previous.units[0]);
  expect(updated.units.slice(1).every(u => u.day > later && u.day <= plan.deadline)).toBe(true);
  expect(updated.units.map(u => u.id)).toEqual(plan.units.map(u => u.id));
  expect(previous.units[1].day < later).toBe(true);
  expect(replan(previous, { deadline: later, dailyMinutes: 120 }, later).error).toContain('105 分钟');
});

it('过期计划允许延长截止日，不能重排到过去', () => {
  const later = addDays(today, 20);
  expect(replan(plan, settings, later).error).toContain('日期');
  const rescheduled = replan(plan, { ...settings, deadline: addDays(later, 6) }, later);
  expect(rescheduled.plan?.units[0].day).toBe(later);
});
