import { GitBranch, GitMerge, Pause, RotateCcw } from 'lucide-react'
import type { RunSummary } from '../../shared/contracts'
import { runStatusClass, runStatusLabel } from './run-presentation'
import { TaskProgress } from './task-progress'

export function TaskDocumentHeader({ run, running, busy, onPause, onResume, onDelivery }: {
  run: RunSummary; running: boolean; busy: boolean
  onPause: () => void; onResume: () => void; onDelivery: () => void
}) {
  const resolution = run.resolution ?? 'open'
  const updated = Date.parse(run.updatedAt)
  return <header className="task-document-header">
    <div className="task-document-title-row">
      <div className="task-document-identity"><small>任务详情 · {run.workspace.split(/[\\/]/).filter(Boolean).at(-1)}</small><h1>{run.title}</h1></div>
      <div className="task-document-actions">
        <span className="task-document-state" data-status={runStatusClass(run)}>{runStatusLabel(run)}</span>
        {resolution === 'open' && run.status === 'completed' && <button className="primary" onClick={onDelivery}><GitMerge size={15}/>交付成果</button>}
        {resolution === 'open' && running && <button className="quiet-button" disabled={busy} onClick={onPause}><Pause size={15}/>暂停执行</button>}
        {resolution === 'open' && run.status === 'paused' && <button className="primary" disabled={busy} onClick={onResume}><RotateCcw size={15}/>恢复任务</button>}
      </div>
    </div>
    <div className="task-document-meta">
      {run.branch && <span title={run.branch}><GitBranch size={14}/><span>{run.branch}</span></span>}
      {Number.isFinite(updated) && <time dateTime={run.updatedAt}>更新于 {new Date(updated).toLocaleString('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time>}
    </div>
    <TaskProgress run={run}/>
  </header>
}
