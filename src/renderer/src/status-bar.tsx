import { connectorEnabled } from '../../shared/connector-preferences'
import { ArrowDown, ArrowUp, CircleDot, GitBranch, Github, Plug, TerminalSquare, FolderOpen, PanelBottomOpen } from 'lucide-react'
import type { AppSettings, ExecutorCapability, GitHubDeliveryStatus, RepositoryInspection, RunSummary } from '../../shared/contracts'
import { executorLabel } from '../../shared/executors'
import { runStatusLabel } from './run-presentation'
import { projectName } from './project-switcher'
import { executorReadiness } from './runtime-readiness'

export function connectorStatus(settings: AppSettings | null, capabilities: ExecutorCapability[]) {
  if (!settings) return { label: '连接器载入中', detail: '正在读取连接器配置', state: 'pending' }
  const members = (settings.execution?.maxParallelAgents ?? 1) > 1 ? settings.execution?.agents ?? [] : []
  const kinds = [...new Set([...Object.values(settings.roles), ...members].map(role => role.executor))]
  const rows = kinds.map(kind => ({ kind, ...executorReadiness(kind, capabilities), ...(!connectorEnabled(settings,kind)?{state:'unavailable',label:'已停用'}:{}) }))
  const authenticated = rows.filter(row => row.state === 'available').length
  return {
    label: authenticated ? `${authenticated}/${rows.length} 已登录` : rows.some(row => row.state === 'pending') ? '待检测' : '未就绪',
    detail: '当前默认分工所需客户端：\n' + rows.map(row => `${executorLabel(row.kind)}：${row.label}`).join('\n') + '\n客户端认证状态；实际模型调用能力需在连接器中检测。',
    state: authenticated === rows.length ? 'ready' : 'pending'
  }
}

export function repositoryStatus(repository: RepositoryInspection) {
  const changes = repository.staged + repository.unstaged + repository.untracked
  return {
    branch: repository.connected ? repository.detached ? `游离 HEAD ${repository.head?.slice(0, 7) ?? ''}` : repository.branch || '未命名分支' : '未连接 Git',
    changes: repository.conflicts ? `${repository.conflicts} 个冲突` : changes ? `${changes} 处改动` : '工作区干净',
    detail: `源项目：${repository.workspace}\n已暂存 ${repository.staged} · 未暂存 ${repository.unstaged} · 未跟踪 ${repository.untracked}${repository.upstream ? `\n相对 ${repository.upstream}：领先 ${repository.ahead} · 落后 ${repository.behind}` : '\n未设置上游分支'}`
  }
}

export function AppStatusBar({ settings, repository, github, capabilities, runningCount, repositoryError, busy, onProject, onConnectors, onRuns, onRefresh, onTerminal, onBranches, onGitHub, selectedRun, unresolvedCount=0, outputOpen=false, onOutput }: {
  onBranches?:()=>void;onGitHub?:()=>void;selectedRun?:RunSummary;unresolvedCount?:number;outputOpen?:boolean;onOutput?:()=>void
  settings: AppSettings | null; repository: RepositoryInspection; github: GitHubDeliveryStatus; capabilities: ExecutorCapability[]
  runningCount: number; repositoryError: string; busy?: string
  onProject: (anchor?:HTMLElement) => void; onConnectors: () => void; onRuns: () => void; onRefresh: () => void; onTerminal: () => void
}) {
  const current = Boolean(settings && repository.workspace === settings.workspace)
  const git = repositoryStatus(repository)
  const connectors = connectorStatus(settings, capabilities)
  const githubLabel = github.available && github.authenticated && github.repository ? 'GitHub 已连接' : 'GitHub 未连接'
  return <footer className="app-statusbar" aria-label="应用状态条">
    <div className="statusbar-group statusbar-project">
      <button className="statusbar-project-switch" aria-label="切换项目" title={settings?.workspace} disabled={!settings} onClick={event=>onProject(event.currentTarget)}><FolderOpen size={13}/><span>{settings?projectName(settings.workspace):'选择项目'}</span></button>
      <button className="statusbar-branch" aria-label={`源项目分支：${current ? git.branch : '载入中'}`} title={current ? git.detail : '正在读取源项目状态'} disabled={!settings} onClick={()=>onBranches?onBranches():onProject()}><GitBranch size={13} /><span>{current ? git.branch : '载入中…'}</span></button>
      {current && repository.connected && <button className={`statusbar-changes${repository.conflicts || repositoryError ? ' warning' : ''}`} disabled={busy === 'repository'} title={repositoryError || `${git.detail}\n点击刷新 Git 与 GitHub 状态`} aria-label="刷新项目状态" onClick={onRefresh}><span>{repositoryError ? 'Git 状态待刷新' : git.changes}</span>{repository.upstream && <span className="statusbar-sync"><ArrowDown size={11} />{repository.behind}<ArrowUp size={11} />{repository.ahead}</span>}</button>}
      <button className="statusbar-github" title={github.message || githubLabel} aria-label={`查看 GitHub 状态：${githubLabel}`} disabled={!settings} onClick={onGitHub??(()=>onProject())}><Github size={13} /><span>{githubLabel}</span></button>
    </div>
    <div className="statusbar-group statusbar-task-state">{onOutput?<button aria-label="运行详情" aria-expanded={outputOpen} onClick={onOutput} title={selectedRun?`${selectedRun.title} · ${runStatusLabel(selectedRun)}`:'按需查看所选任务的输出、验证与问题'}><PanelBottomOpen size={13}/><span>{selectedRun?`${selectedRun.title} · ${runStatusLabel(selectedRun)}`:runningCount?`${runningCount} 项运行中`:unresolvedCount?`${unresolvedCount} 项待处理任务`:'暂无进行中任务'}</span></button>:null}</div>
    <div className="statusbar-group statusbar-tools">
      {!onOutput && runningCount > 0 && <button className="statusbar-running" title="查看运行记录" onClick={onRuns}><CircleDot size={12} /><span>{runningCount} 个运行中</span></button>}
      <button className={`statusbar-connection ${connectors.state}`} title={`打开连接器管理\n${connectors.detail}`} aria-label={`连接器状态：${connectors.label}`} disabled={!settings} onClick={onConnectors}><Plug size={13} /><span><span className="statusbar-connection-label">连接器 </span>{connectors.label}</span></button>
      <button className="statusbar-terminal" aria-label="打开命令行" title={`打开源项目终端${settings ? `：${settings.workspace}` : ''}`} disabled={!settings || busy === 'terminal'} onClick={onTerminal}><TerminalSquare size={14} /><span>终端</span></button>
    </div>
  </footer>
}
