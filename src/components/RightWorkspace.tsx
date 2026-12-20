import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

const tabs = ['ai', 'notes', 'quiz', 'lesson'] as const;
export type RightPanel = typeof tabs[number];
const labels = { ai: 'AI 助手', notes: '我的笔记', quiz: '随堂测验', lesson: '互动课堂' };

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
  const panels = { ai: aiPanel, notes: notesPanel, quiz: quizPanel, lesson: lessonPanel };
  const tabList = useRef<HTMLDivElement>(null);
  const previousPanel = useRef(activePanel);
  useEffect(() => {
    if (previousPanel.current !== activePanel) {
      previousPanel.current = activePanel;
      tabList.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus();
    }
  }, [activePanel]);

  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = tabs.indexOf(activePanel);
    const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 };
    if (!Object.hasOwn(next, event.key)) return;
    event.preventDefault();
    onPanelChange(tabs[next[event.key as keyof typeof next]]);
  }

  return <section className="workspace-column assistant-column right-workspace" aria-label="学习工作区">
    <div className="right-workspace-tabs" role="tablist" ref={tabList} aria-label="学习工具">
      {tabs.map(key => <button key={key} type="button" role="tab" id={id + '-' + key + '-tab'}
        aria-selected={activePanel === key} aria-controls={id + '-' + key + '-panel'}
        tabIndex={activePanel === key ? 0 : -1} onClick={() => onPanelChange(key)} onKeyDown={handleKey}>
        {labels[key]}
      </button>)}
    </div>
    {tabs.map(key => <div key={key} role="tabpanel" id={id + '-' + key + '-panel'}
      aria-labelledby={id + '-' + key + '-tab'} className="right-workspace-panel"
      hidden={activePanel !== key} tabIndex={0}>{panels[key]}</div>)}
  </section>;
}
