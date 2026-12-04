import type { MouseEvent } from 'react'
import { Check, ChevronDown, GitBranch, Globe2, Plus, Search, X } from 'lucide-react'
import type { RunSummary } from '../../shared/contracts'
import { runCategory, runStatusClass, runStatusLabel } from './run-presentation'

export function taskCommandGroups(runs: RunSummary[], workspace: string, query: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const matches = runs.filter(run => run.workspace === workspace && terms.every(term => `${run.title}\n${run.objective}\n${run.branch ?? ''}`.toLocaleLowerCase().includes(term)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return ([['running', '正在运行'], ['waiting', '待处理'], ['recent', '最近任务']] as const).map(([id, label]) => ({ id, label, tasks: matches.filter(run => {
    const category = runCategory(run)
    return id === 'running' ? category === 'running' : id === 'waiting' ? ['approval', 'paused', 'delivery'].includes(category) : !['running', 'approval', 'paused', 'delivery'].includes(category)
  }) }))
}

function taskSubtitle(run: RunSummary) {
  const phase = run.status === 'paused' || run.status === 'failed' ? run.checkpointPhase : run.status
  const stage = phase === 'planning' || phase === 'awaiting_approval' ? '规划' : phase === 'implementing' ? '实现' : phase === 'verifying' ? '验证' : phase === 'reviewing' || phase === 'awaiting_review_approval' ? '审核' : ''
  return `${stage ? `${stage} · ` : ''}${runStatusLabel(run)}`
}

export function TaskCommandSidebar({ runs, workspace, branch, selectedId, query, busy, onQuery, onSelect, onMenu, onProjects, onNew }: {
  runs: RunSummary[]; workspace: string; branch?: string; selectedId?: string; query: string; busy?: boolean
  onQuery: (query: string) => void; onSelect: (id: string) => void; onMenu: (run: RunSummary, event: MouseEvent) => void; onProjects: () => void; onNew: () => void
}) {
  const groups = taskCommandGroups(runs, workspace, query)
  const name = workspace.split(/[\\/]/).filter(Boolean).pop() || '选择项目'
  return <aside className="sidebar command-sidebar" aria-label="任务指挥台">
    <div className="command-sidebar-head"><h2>任务指挥台</h2><button type="button" aria-label="新建任务" title="新建任务" onClick={onNew}><Plus size={18} /></button></div>
    <label className="sidebar-search"><Search size={18} /><input aria-label="搜索任务" placeholder="搜索任务…" value={query} onChange={event => onQuery(event.target.value)} />{query && <button type="button" aria-label="清空项目搜索" onClick={() => onQuery('')}><X size={14} /></button>}</label>
    <div className="command-project"><button className="command-project-name" title={workspace} onClick={onProjects} disabled={busy}><Globe2 size={18} /><b>{name}</b></button><button className="command-project-branch" title={branch || '查看项目与分支'} onClick={onProjects}><GitBranch size={17} /><span>{branch || '查看项目与分支'}</span><ChevronDown size={13} /></button></div>
    <div className="command-task-groups">
      {groups.map(group => <details className={`command-task-group group-${group.id}`} open key={`${group.id}:${query.trim()}`}>
        <summary><ChevronDown size={14} /><span>{group.label}</span>{group.id !== 'recent' && <small>{group.tasks.length}</small>}</summary>
        <div className="run-list">{group.tasks.map(run => <button type="button" key={run.id} title={run.title} aria-current={selectedId === run.id ? 'true' : undefined} className={selectedId === run.id ? 'run-item selected' : 'run-item'} onClick={() => onSelect(run.id)} onContextMenu={event => onMenu(run, event)}>
          {run.resolution === 'merged' ? <Check className="task-status-check" size={15} /> : <span className={`status-dot ${runStatusClass(run)}`} />}
          <span><b>{run.title}</b><small>{group.id === 'recent' ? `${new Date(run.updatedAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })} · ${runStatusLabel(run)}` : taskSubtitle(run)}</small></span>
        </button>)}</div>
        {group.tasks.length === 0 && <p className="task-group-empty">{query ? '没有匹配的任务' : group.id === 'running' ? '暂无运行中的任务' : group.id === 'waiting' ? '暂无待处理任务' : '暂无最近任务'}</p>}
      </details>)}
    </div>
  </aside>
}
