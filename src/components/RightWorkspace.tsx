import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

const tabs = ['ai', 'lesson', 'notes'] as const;
export type RightPanel = typeof tabs[number] | 'quiz';
const labels = { ai: '快速解答', lesson: '互动讲解', notes: '我的笔记' };

type RightWorkspaceProps = {
  activePanel: RightPanel;
  onPanelChange: (panel: RightPanel) => void;
  aiPanel: ReactNode;
  notesPanel: ReactNode;
  quizPanel: ReactNode;
  lessonPanel: ReactNode;
};

export function RightWorkspace({ activePanel, onPanelChange, aiPanel, notesPanel, quizPanel, lessonPanel }: RightWorkspaceProps) {
  const id = useId();
  const panels = { ai: aiPanel, notes: notesPanel, lesson: lessonPanel };
  const tabList = useRef<HTMLDivElement>(null);
  const previousPanel = useRef(activePanel);
  useEffect(() => {
    if (previousPanel.current !== activePanel) {
      previousPanel.current = activePanel;
      tabList.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus();
    }
  }, [activePanel]);

  const selected = activePanel === 'quiz' ? 'lesson' : activePanel;
  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = tabs.indexOf(selected);
    const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 };
    if (!Object.hasOwn(next, event.key)) return;
    event.preventDefault();
    onPanelChange(tabs[next[event.key as keyof typeof next]]);
  }

  return <section className="workspace-column assistant-column right-workspace" aria-label="学习工作区">
    <div className="right-workspace-tabs" role="tablist" ref={tabList} aria-label="学习工具">
      {tabs.map(key => <button key={key} type="button" role="tab" id={id + '-' + key + '-tab'}
        aria-selected={selected === key} aria-controls={id + '-' + key + '-panel'}
        tabIndex={selected === key ? 0 : -1} onClick={() => onPanelChange(key)} onKeyDown={handleKey}>
        {labels[key]}
      </button>)}
    </div>
    {tabs.map(key => <div key={key} role="tabpanel" id={id + '-' + key + '-panel'}
      aria-labelledby={id + '-' + key + '-tab'} className="right-workspace-panel"
      hidden={selected !== key} tabIndex={0}>
      {key === 'lesson' ? <>
        <div hidden={activePanel === 'quiz'}>{lessonPanel}</div>
        {activePanel === 'quiz' && <>
          <button type="button" className="back-to-lesson" onClick={() => onPanelChange('lesson')}><span aria-hidden="true">←&nbsp;</span>返回讲解</button>
          {quizPanel}
        </>}
      </> : panels[key]}
    </div>)}
  </section>;
}
