import type { ReactNode } from 'react'
import { Brain, Files, GitBranch, Home, Layers, Target } from 'lucide-react'
import type { WorkspaceActivity } from './ide-workspace'
import { workspaceNavigation } from './workspace-navigation'

const icons = { conversations: Home, tasks: Layers, explorer: Files, scm: GitBranch, goals: Target, memory: Brain }

export function WorkspaceRail({ activity, onActivity, children }: {
  activity: WorkspaceActivity; onActivity: (activity: WorkspaceActivity) => void; children: ReactNode
}) {
  return <aside className="workspace-rail" aria-label="应用导航">
    <nav aria-label="工作区导航">{workspaceNavigation.map(item => {
      const Icon = icons[item.id]
      return <button type="button" key={item.id} aria-label={item.label} aria-current={activity === item.id ? 'page' : undefined} onClick={() => onActivity(item.id)}>
        <Icon size={21} strokeWidth={1.7}/><span className="workspace-rail-tooltip" aria-hidden="true">{item.label}</span>
      </button>
    })}</nav>
    <div className="workspace-rail-utilities">{children}</div>
  </aside>
}
