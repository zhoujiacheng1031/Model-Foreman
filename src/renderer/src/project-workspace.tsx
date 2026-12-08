import type { ReactNode } from 'react'
import { ArrowLeft, GitBranch } from 'lucide-react'
import type { RunSummary } from '../../shared/contracts'
import { RepositoryGraph } from './repository-graph'

export function ProjectWorkspace({
  workspace,
  runs,
  scopeRunId,
  onScope,
  onOpenTask,
  repositoryActivity
}: {
  workspace: string
  branch: string
  runs: RunSummary[]
  scopeRunId: string
  onScope: (id: string) => void
  onOpenTask: (id: string) => void
  repositoryActivity: ReactNode
}) {
  const worktrees = runs.filter(
    (run) => run.workspace === workspace && run.executionWorkspace && (run.resolution ?? 'open') === 'open'
  )
  const scope = worktrees.find((run) => run.id === scopeRunId),
    unavailable = !!scopeRunId && !scope
  return (
    <div className="page workspace-page repository-page">
      <header className="page-command-bar">
        <div>
          <span>
            <small>{workspace.split(/[\\/]/).filter(Boolean).at(-1)}</small>
            <h1>变更</h1>
            <p>沿提交历史，查看分支关系与每一次改动。</p>
          </span>
        </div>
        {scope && (
          <button className="quiet-button" onClick={() => onOpenTask(scope.id)}>
            <ArrowLeft size={15} />
            返回任务
          </button>
        )}
      </header>
      <div className="repository-scope">
        <GitBranch size={16} />
        <label htmlFor="repository-scope">工作区</label>
        <select
          id="repository-scope"
          aria-label="浏览工作区"
          value={scopeRunId}
          onChange={(event) => onScope(event.target.value)}
        >
          {unavailable && <option value={scopeRunId}>原任务工作区已不可用</option>}
          <option value="">源项目</option>
          {worktrees.map((run) => (
            <option key={run.id} value={run.id}>
              任务 · {run.title}
            </option>
          ))}
        </select>
        {scope && <span title={scope.branch}>{scope.branch}</span>}
      </div>
      {unavailable ? (
        <div className="workspace-preview-empty">
          <h2>任务工作区已关闭或移除</h2>
          <p>请在上方选择源项目或其他任务工作区。</p>
        </div>
      ) : (
        <RepositoryGraph
          key={`${workspace}:${scopeRunId}`}
          workspace={workspace}
          runId={scope?.id}
          remoteChecks={!scope ? repositoryActivity : undefined}
        />
      )}
    </div>
  )
}
