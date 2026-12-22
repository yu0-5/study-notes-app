import { useEffect, useMemo, useState } from 'react';
import { dailyLimits, MAX_PLAN_DAYS, stages, UNIT_MINUTES, type StudyPlan, type PlanUnit } from '../../shared/plan';
import { PAGE_BREAK } from '../../shared/pdf';
import { addDays, buildPlan, localDay, pageLabel, replan, type Schedule, type Selection } from '../utils/planBuilder';
import type { StudyDocument } from '../types/document';
import '../styles/plan.css';

type Props = {
  documents: StudyDocument[];
  selectedId: string;
  plan?: StudyPlan;
  warning?: string;
  disabled: boolean;
  hasChanges: boolean;
  onSave: (plan?: StudyPlan) => Promise<boolean>;
  onOpen: (unit: PlanUnit) => void;
  onCards: () => void;
  dueCards: number;
  onBack: () => void;
};

function displayDay(day: string) {
  return Number(day.slice(5, 7)) + ' 月 ' + Number(day.slice(-2)) + ' 日';
}

function useToday() {
  const [today, setToday] = useState(() => localDay());
  useEffect(() => {
    const refresh = () => setToday(localDay());
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, []);
  return today;
}

function choice(doc: StudyDocument): Selection {
  const pages = doc.format === 'pdf' ? { from: 1, to: doc.content.split(PAGE_BREAK).length } : undefined;
  return { documentId: doc.id, level: 'new', pages };
}

type AgendaProps = Pick<Props, 'documents' | 'disabled'> & {
  units: PlanUnit[];
  today: string;
  onOpen?: Props['onOpen'];
  onToggle?: (unit: PlanUnit) => void;
};

function Agenda({ units, documents, today, onOpen, onToggle, disabled }: AgendaProps) {
  const days = new Map<string, PlanUnit[]>();
  for (const unit of units) {
    if (!days.has(unit.day)) days.set(unit.day, []);
    days.get(unit.day)!.push(unit);
  }
  return <div className="plan-agenda">
    {[...days.keys()].sort().map(day => <section key={day}>
      <h3>{displayDay(day)}
        {day === today && <span>今天</span>}
        {day < today && days.get(day)!.some(u => !u.completedOn) && <span className="plan-late">有逾期任务</span>}
        <small>{days.get(day)!.length * UNIT_MINUTES} 分钟</small>
      </h3>
      {days.get(day)!.map(unit => {
        const title = documents.find(d => d.id === unit.documentId)?.title;
        const stage = stages[unit.stage].name;
        return <div key={unit.id} className={'plan-row' + (unit.completedOn ? ' is-done' : '')}>
          {onToggle && <input type="checkbox" checked={Boolean(unit.completedOn)} disabled={disabled}
            aria-label={stage + ' ' + title + ' ' + pageLabel(unit.pages) + ' 完成'} onChange={() => onToggle(unit)} />}
          <span data-stage={unit.stage}>{stage}</span>
          <div>{title}{unit.pages && <small>{pageLabel(unit.pages)}</small>}</div>
          {onOpen && <button type="button" disabled={disabled} onClick={() => onOpen(unit)}>打开 ↗</button>}
        </div>;
      })}
    </section>)}
  </div>;
}

type EditorProps = Pick<Props, 'documents' | 'selectedId' | 'disabled' | 'plan'> & {
  today: string;
  adjusting: boolean;
  onConfirm: (plan: StudyPlan) => void;
  onCancel: () => void;
};

function PlanEditor({ documents, selectedId, today, plan, adjusting, disabled, onConfirm, onCancel }: EditorProps) {
  const original = adjusting ? plan : undefined;
  const [goal, setGoal] = useState(original?.goal ?? '');
  const [options, setOptions] = useState<Schedule>({
    deadline: original && original.deadline >= today ? original.deadline : addDays(today, 13),
    dailyMinutes: original?.dailyMinutes ?? 30,
  });
  const [selections, setSelections] = useState(() => documents.filter(d => d.id === selectedId).map(choice));
  const counts = useMemo(() => new Map(documents.filter(d => d.format === 'pdf')
    .map(d => [d.id, d.content.split(PAGE_BREAK).length])), [documents]);
  const result = useMemo(() => original ? replan(original, options, today)
    : buildPlan({ ...options, goal, selections }, documents, today), [original, options, goal, selections, documents, today]);
  const draft = result.plan;
  const pending = draft?.units.filter(u => !u.completedOn) ?? [];
  const changed = original ? pending.filter(u => original.units.find(old => old.id === u.id)?.day !== u.day).length : 0;
  function change(next: Selection) {
    setSelections(previous => previous.map(s => s.documentId === next.documentId ? next : s));
  }

  return <div className="plan-layout">
    <section className="plan-card plan-settings">
      <h2>{original ? '调整剩余任务' : '制定学习计划'}</h2>
      {original ? <p>保留已完成的任务。从今天起重新分配剩余时间，确认后生效。</p> :
        <label>学习目标<input placeholder="例如，掌握 TCP 拥塞控制，准备期末考试" maxLength={100}
          value={goal} onChange={e => setGoal(e.target.value)} /></label>}
      <div className="plan-dates">
        <label>截止日期<input type="date" min={today} max={addDays(today, MAX_PLAN_DAYS - 1)} value={options.deadline}
          onChange={e => setOptions({ ...options, deadline: e.target.value })} /></label>
        <label>每日可用时间<select value={options.dailyMinutes} onChange={e => setOptions({ ...options,
          dailyMinutes: Number(e.target.value) as Schedule['dailyMinutes'] })}>
          {dailyLimits.map(m => <option key={m} value={m}>{m} 分钟</option>)}
        </select></label>
      </div>
      {!original && <>
        <h3>资料与熟悉程度 <small>已选 {selections.length} / 5</small></h3>
        <div className="plan-choices">
          {documents.map(doc => {
            const selected = selections.find(s => s.documentId === doc.id);
            const pages = selected?.pages;
            return <div key={doc.id}>
              <label><input type="checkbox" checked={Boolean(selected)} disabled={!selected && selections.length >= 5}
                onChange={() => setSelections(selected ? selections.filter(s => s !== selected) : [...selections, choice(doc)])} />
                {doc.title}</label>
              {selected && <div className="plan-config">
                <select aria-label={doc.title + ' 熟悉程度'} value={selected.level}
                  onChange={e => change({ ...selected, level: e.target.value as Selection['level'] })}>
                  <option value="new">初学 · 3 步</option><option value="familiar">学过 · 2 步</option>
                  <option value="review">仅自测 · 1 步</option>
                </select>
                {pages && <label>页码 <input type="number" aria-label={doc.title + ' 起始页'} min={1} max={counts.get(doc.id)}
                  value={pages.from || ''} onChange={e => change({ ...selected, pages: { ...pages, from: Number(e.target.value) } })} />
                  至 <input type="number" aria-label={doc.title + ' 结束页'} min={1} max={counts.get(doc.id)}
                    value={pages.to || ''} onChange={e => change({ ...selected, pages: { ...pages, to: Number(e.target.value) } })} />
                  / {counts.get(doc.id)}</label>}
              </div>}
            </div>;
          })}
        </div>
        <p>初学从梳理重点开始，学过的资料从练习开始。每步预计 15 分钟，PDF 每组最多 5 页。</p>
      </>}
      <div className="plan-actions">
        <button className="plan-primary" type="button" disabled={!draft || disabled}
          onClick={() => { if (draft) onConfirm(draft); }}>{original ? '确认重排' : plan ? '替换原计划' : '确认创建'}</button>
        <button type="button" onClick={onCancel} disabled={disabled}>取消</button>
      </div>
      <p>{plan && !original && '替换后原计划的进度会清除。'}确认时一并保存资料与笔记。排期在本地完成。</p>
    </section>
    <section className="plan-card plan-preview" aria-label="排期预览">
      <h2>排期预览</h2>
      {draft ? <>
        <p role="status">{pending.length} 个待办 · 预计 {pending.length * UNIT_MINUTES} 分钟
          {original && ' · ' + changed + ' 个任务调整日期'}</p>
        <Agenda documents={documents} units={pending} today={today} disabled={disabled} />
      </> : <div className="plan-empty" role="status">
        <span aria-hidden="true">▤</span>
        {goal.trim() ? result.error : '填写学习目标，选择资料后，这里会显示每天的安排。'}
      </div>}
    </section>
  </div>;
}

export function StudyPlanPage({ documents, selectedId, plan, warning, disabled, hasChanges, onSave, onOpen, onBack, onCards, dueCards }: Props) {
  const today = useToday();
  const [mode, setMode] = useState<'create' | 'adjust' | 'view'>('view');
  const [filter, setFilter] = useState<'all' | 'due' | 'pending'>('all');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const pending = plan?.units.filter(u => !u.completedOn) ?? [];
  const late = pending.filter(u => u.day < today).length;
  const due = pending.filter(u => u.day <= today);
  const done = (plan?.units.length ?? 0) - pending.length;
  const next = pending[0];

  async function commit(nextPlan: StudyPlan | undefined, message: string) {
    if (disabled) return;
    setError(''); setSaved('');
    if (!await onSave(nextPlan)) {
      setError('保存失败，原计划未变。请检查存储空间、连接和同步状态后重试。');
      return;
    }
    if (mode !== 'view') setFilter('all');
    setMode('view');
    setSaved(message);
  }
  function toggle(unit: PlanUnit) {
    if (!plan || (hasChanges && !window.confirm('更新进度时会一并保存当前资料和笔记，继续吗？'))) return;
    const units = plan.units.map(u => u.id === unit.id ?
      { ...u, completedOn: u.completedOn ? undefined : today } : u);
    // 提前做完后又缩短过截止日，撤销时不可留下越界任务。
    if (unit.completedOn && unit.day > plan.deadline) {
      const result = replan({ ...plan, units }, plan, today);
      if (!result.plan) { setError(result.error); return; }
      if (window.confirm('原日期已超出截止日，撤销后将重新安排所有未完成任务。继续吗？')) {
        void commit(result.plan, '进度已保存');
      }
      return;
    }
    void commit({ ...plan, units }, '进度已保存');
  }
  return <main className="plan-page">
    <div className="plan-wrap">
      <header className="plan-heading">
        <h1>学习计划</h1><span>{displayDay(today)}</span>
        <button type="button" onClick={onBack}>返回研读 →</button>
      </header>
      {dueCards > 0 && <p><button type="button" onClick={onCards}>到期闪卡 · {dueCards} 张，开始复习 →</button></p>}
      {(error || warning) && <p role="alert">{error || warning}</p>}
      {!documents.length ? <div className="plan-card">请先从首页导入学习资料，再来制定计划。</div> :
        !plan || mode !== 'view' ? <PlanEditor key={mode} documents={documents} selectedId={selectedId} today={today}
          plan={plan} adjusting={mode === 'adjust'} disabled={disabled} onConfirm={p => void commit(p, '计划已保存')}
          onCancel={() => { setError(''); if (plan) setMode('view'); else onBack(); }} /> : <>
        <section className="plan-overview">
          <div>
            <h2>{plan.goal}</h2>
            <p>截止 {displayDay(plan.deadline)} · 每天 {plan.dailyMinutes} 分钟 · 剩余 {pending.length * UNIT_MINUTES} 分钟</p>
            <progress max={plan.units.length} value={done} aria-label="计划完成进度" />
            <p>已完成 {done} / {plan.units.length} 个任务 <span role="status">{saved}</span></p>
          </div>
          <div className="plan-actions">
            {next && <button type="button" disabled={disabled} onClick={() => setMode('adjust')}>重排剩余任务</button>}
            <button type="button" disabled={disabled} onClick={() => setMode('create')}>新建计划</button>
          </div>
        </section>
        <div className="plan-layout">
          <section className="plan-card plan-focus">
            <h2>{!next ? '全部完成' : due.length ? '今日待办 · ' + due.length : '下一次学习'}</h2>
            {late > 0 && <p className="plan-late">有 {late} 个任务已逾期，可重排剩余任务。</p>}
            {next ? <>
              <p>{displayDay(next.day)} · {UNIT_MINUTES} 分钟</p>
              <h3>{stages[next.stage].name} · {documents.find(d => d.id === next.documentId)?.title} {pageLabel(next.pages)}</h3>
              <p>{stages[next.stage].prompt}</p>
              <button className="plan-primary" type="button" disabled={disabled} onClick={() => onOpen(next)}>
                {due.length ? '开始学习' : '提前学习'} →</button>
              <p>{next.stage === 'recall' ? '打开原文与随堂测验，点击生成测验后才会调用模型。' : '打开原文并准备问题，已有草稿会保留。手动发送后才会调用模型。'}</p>
            </> : <p>所有任务已完成。你可以回看任务记录，或为下一份资料制定计划。</p>}
          </section>
          <section className="plan-card">
            <div className="plan-filters">
              {(['all', 'due', 'pending'] as const).map((key, i) => <button type="button" key={key}
                aria-pressed={filter === key} onClick={() => setFilter(key)}>{['全部安排', '今日及逾期', '未完成'][i]}</button>)}
            </div>
            {filter !== 'all' && !(filter === 'due' ? due : pending).length && <p>暂无待办。</p>}
            <Agenda documents={documents} units={filter === 'all' ? plan.units : filter === 'due' ? due : pending}
              today={today} onToggle={toggle} onOpen={onOpen} disabled={disabled} />
          </section>
        </div>
        <button type="button" className="plan-remove" disabled={disabled}
          onClick={() => { if (window.confirm('删除这份计划和完成记录？现有资料与笔记会一并保存。')) void commit(undefined, ''); }}>删除计划</button>
      </>}
    </div>
  </main>;
}
