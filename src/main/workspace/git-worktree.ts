import { execFile } from 'node:child_process'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { RunSummary } from '../../shared/contracts'
import type { PreparedWorkspace, WorkspaceDeliveryState, WorkspaceManager } from './types'
import { ensureWorkspaceBaseline } from './bootstrap'
import { AgentWorkspaces } from '../parallel/agent-workspaces'
import { workspaceContentTree } from './content-tree'
import { readWorkspaceChanges } from './changes'

const execFileAsync = promisify(execFile)

export class GitWorktreeManager implements WorkspaceManager {
  constructor(private readonly worktreeRoot: string) {}

  async assertDeliveryEvidence(run: RunSummary): Promise<void> {
    const { path } = await this.managed(run)
    if (!run.verification?.contentTree) throw new Error('缺少验证时的文件快照，请先重新验证与审核。')
    if ((await this.git(path, ['symbolic-ref', '--short', 'HEAD'])).trim() !== run.branch) throw new Error('任务分支已变化，请先检查工作区并重新验证与审核。')
    if (await workspaceContentTree(path) !== run.verification.contentTree) throw new Error('任务文件在验证后发生变化，请先重新验证与审核。')
  }

  async prepare(run: RunSummary): Promise<PreparedWorkspace> {
    const key = resolve(run.workspace)
    const previous = this.preparations.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => { release = resolve })
    this.preparations.set(key,current)
    await previous
    try { return await this.prepareExclusive(run) }
    finally { release(); if (this.preparations.get(key) === current) this.preparations.delete(key) }
  }

  private readonly preparations = new Map<string,Promise<void>>()
  private async prepareExclusive(run: RunSummary): Promise<PreparedWorkspace> {
    const baseline = await ensureWorkspaceBaseline(run.workspace)
    const { repository } = baseline
    const baseCommit = baseline.head
    const sourceDirty = Boolean((await this.git(repository, ['status', '--porcelain'])).trim())
    const branch = `foreman/${slug(run.title)}-${run.id.slice(0, 8)}`
    const projectWorktreeRoot = join(repository, '.foreman', 'worktrees')
    const path = join(projectWorktreeRoot, run.id)
    await this.ensureLocalExclude(repository)
    await mkdir(projectWorktreeRoot, { recursive: true })
    await this.git(repository, ['worktree', 'add', '-b', branch, path, baseCommit])
    return { path, branch, baseCommit, isolated: true, sourceDirty, initializedRepository: baseline.initializedRepository }
  }

  async inspect(run: RunSummary) {
    const { path, baseCommit } = await this.managed(run)
    return readWorkspaceChanges(path, baseCommit)
  }

  async merge(run: RunSummary) {
    const { path, branch } = await this.managed(run)
    const repository = (await this.git(run.workspace, ['rev-parse', '--show-toplevel'])).trim()
    const sourceStatus = await this.git(repository, ['status', '--porcelain'])
    if (sourceStatus.trim()) {
      const counts = statusCounts(sourceStatus)
      throw new Error(`源项目有已暂存 ${counts.staged} 个、未暂存 ${counts.unstaged} 个、未跟踪 ${counts.untracked} 个文件。请在交付向导中逐步保护这些改动后再合并。`)
    }
    if ((await this.git(path, ['status', '--porcelain'])).trim()) {
      await this.git(path, ['add', '-A'])
      await this.git(path, ['-c', 'user.name=Model Foreman', '-c', 'user.email=local@model-foreman.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', `Model Foreman: ${commitTitle(run.title)}`])
    }
    const commit = (await this.git(path, ['rev-parse', 'HEAD'])).trim()
    if (run.verification?.contentTree) await this.assertDeliveryEvidence(run)
    await this.git(repository, ['merge', '--ff-only', branch])
    let cleanupWarning: string | undefined
    try { await new AgentWorkspaces().cleanup(run, false); await this.cleanup(repository, path, branch, false) }
    catch (error) { cleanupWarning = cleanupMessage(error) }
    return { commit, cleanupWarning }
  }

  async inspectDelivery(run: RunSummary): Promise<WorkspaceDeliveryState> {
    const { path, branch, baseCommit } = await this.managed(run)
    const repository = (await this.git(run.workspace, ['rev-parse', '--show-toplevel'])).trim()
    const [sourceStatus, taskStatus, sourceHead, branchHead, stashList] = await Promise.all([
      this.git(repository, ['status', '--porcelain']), this.git(path, ['status', '--porcelain']),
      this.git(repository, ['rev-parse', 'HEAD']), this.git(repository, ['rev-parse', branch]),
      this.git(repository, ['stash', 'list', '--format=%gd%x09%s'])
    ])
    const marker = stashMarker(run.id)
    const protectedRef = stashList.split('\n').find((line) => line.endsWith(`\tOn ${(line.match(/On ([^:]+):/)?.[1] ?? '')}: ${marker}`) || line.includes(marker))?.split('\t')[0]
    const taskHead = branchHead.trim()
    const sourceContainsTask = (await this.git(repository, ['merge-base', taskHead, sourceHead.trim()])).trim() === taskHead
    return {
      sourceChanges: statusCounts(sourceStatus), taskChanges: statusCounts(taskStatus),
      sourceFiles: statusFiles(sourceStatus), taskFiles: statusFiles(taskStatus),
      protectedRef, merged: sourceContainsTask && (taskHead !== baseCommit || !taskStatus.trim()), commit: taskHead
    }
  }

  async protectSource(run: RunSummary): Promise<void> {
    const repository = (await this.git(run.workspace, ['rev-parse', '--show-toplevel'])).trim()
    if (!(await this.git(repository, ['status', '--porcelain'])).trim()) return
    await this.git(repository, ['stash', 'push', '--include-untracked', '-m', stashMarker(run.id)])
  }

  async commitTask(run: RunSummary): Promise<string> {
    const { path } = await this.managed(run)
    if ((await this.git(path, ['status', '--porcelain'])).trim()) {
      await this.git(path, ['add', '-A'])
      await this.git(path, ['-c', 'user.name=Model Foreman', '-c', 'user.email=local@model-foreman.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', `Model Foreman: ${commitTitle(run.title)}`])
    }
    return (await this.git(path, ['rev-parse', 'HEAD'])).trim()
  }

  async mergeCommitted(run: RunSummary): Promise<string> {
    const { path, branch } = await this.managed(run)
    const repository = (await this.git(run.workspace, ['rev-parse', '--show-toplevel'])).trim()
    const sourceStatus = await this.git(repository, ['status', '--porcelain'])
    if (sourceStatus.trim()) {
      const counts = statusCounts(sourceStatus)
      throw new Error(`源项目仍有已暂存 ${counts.staged} 个、未暂存 ${counts.unstaged} 个、未跟踪 ${counts.untracked} 个文件，请先完成交付向导的“保护已有改动”。`)
    }
    if ((await this.git(path, ['status', '--porcelain'])).trim()) throw new Error('任务改动尚未创建提交，请先完成交付向导的“创建任务提交”。')
    if (run.verification?.contentTree) await this.assertDeliveryEvidence(run)
    await this.git(repository, ['merge', '--ff-only', branch])
    return (await this.git(repository, ['rev-parse', 'HEAD'])).trim()
  }

  async refreshSource(run: RunSummary): Promise<{ baseCommit: string }> {
    const { path } = await this.managed(run)
    const repository = (await this.git(run.workspace, ['rev-parse','--show-toplevel'])).trim()
    await this.commitTask(run)
    if (run.verification?.contentTree) await this.assertDeliveryEvidence(run)
    const baseCommit = (await this.git(repository,['rev-parse','HEAD'])).trim()
    try {
      await this.git(path, ['-c','user.name=Model Foreman','-c','user.email=local@model-foreman.invalid','-c','commit.gpgSign=false','merge','--no-edit',baseCommit])
    } catch {
      await this.git(path,['merge','--abort']).catch(() => {})
      throw new Error('更新交付基线发生冲突，源项目未修改；任务工作区与分支保留，请检查冲突后再验收。')
    }
    return { baseCommit }
  }

  async restoreSource(run: RunSummary): Promise<void> {
    const state = await this.inspectDelivery(run)
    if (!state.protectedRef) return
    const repository = (await this.git(run.workspace, ['rev-parse', '--show-toplevel'])).trim()
    await this.git(repository, ['stash', 'pop', '--index', state.protectedRef])
  }

  async cleanupMerged(run: RunSummary): Promise<void> {
    await new AgentWorkspaces().cleanup(run, false)
    const { path, branch } = await this.managed(run)
    const repository = (await this.git(run.workspace, ['rev-parse', '--show-toplevel'])).trim()
    await this.cleanup(repository, path, branch, false)
  }

  async discard(run: RunSummary) {
    await new AgentWorkspaces().cleanup(run, true)
    const { path, branch } = await this.managed(run)
    const repository = (await this.git(run.workspace, ['rev-parse', '--show-toplevel'])).trim()
    await this.cleanup(repository, path, branch, true)
    return {}
  }

  private async git(cwd: string, args: string[], environment?: NodeJS.ProcessEnv): Promise<string> {
    try {
      const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024, env: environment ? { ...process.env, ...environment } : process.env })
      return stdout
    } catch (error) {
      const detail = error as Error & { stderr?: string }
      throw new Error(detail.stderr?.trim() || detail.message || 'Git worktree 操作失败')
    }
  }

  private async managed(run: RunSummary): Promise<{ path: string; branch: string; baseCommit: string }> {
    if (!run.executionWorkspace || !run.branch || !run.baseCommit) throw new Error('任务缺少 worktree 元数据')
    const path = resolve(run.executionWorkspace)
    const repository = (await this.git(run.workspace, ['rev-parse', '--show-toplevel'])).trim()
    const roots = [resolve(repository, '.foreman', 'worktrees') + sep, resolve(this.worktreeRoot) + sep]
    if (!roots.some((root) => path.startsWith(root)) || !run.branch.startsWith('foreman/')) throw new Error('拒绝操作非 Model Foreman 管理的 worktree')
    return { path, branch: run.branch, baseCommit: run.baseCommit }
  }

  private async ensureLocalExclude(repository: string): Promise<void> {
    const gitPath = (await this.git(repository, ['rev-parse', '--git-path', 'info/exclude'])).trim()
    const excludePath = resolve(repository, gitPath)
    await mkdir(resolve(excludePath, '..'), { recursive: true })
    let current = ''
    try { current = await readFile(excludePath, 'utf8') } catch { /* Git may not have created info/exclude yet. */ }
    if (!current.split(/\r?\n/).includes('.foreman/')) {
      await appendFile(excludePath, `${current && !current.endsWith('\n') ? '\n' : ''}.foreman/\n`, 'utf8')
    }
  }

  private async cleanup(repository: string, path: string, branch: string, force: boolean): Promise<void> {
    await this.git(repository, ['worktree', 'remove', ...(force ? ['--force'] : []), path])
    await this.git(repository, ['branch', force ? '-D' : '-d', branch])
  }
}

function statusCounts(status: string): { staged: number; unstaged: number; untracked: number } {
  return status.split('\n').filter(Boolean).reduce((counts, line) => {
    if (line.startsWith('??')) counts.untracked += 1
    else {
      if (line[0] && line[0] !== ' ') counts.staged += 1
      if (line[1] && line[1] !== ' ') counts.unstaged += 1
    }
    return counts
  }, { staged: 0, unstaged: 0, untracked: 0 })
}

function stashMarker(runId: string): string { return `model-foreman:${runId}` }
function statusFiles(status: string): string[] {
  return status.split('\n').filter(Boolean).map((line) => line.slice(3).replace(/^.* -> /, '')).filter(Boolean)
}

function slug(value: string): string {
  const normalized = value.toLowerCase().trim().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-|-$/g, '')
  return (normalized || 'task').slice(0, 28)
}

function commitTitle(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim().slice(0, 72) || 'task changes'
}

function cleanupMessage(error: unknown): string {
  return error instanceof Error ? `变更已合并，但自动清理未完成：${error.message}` : '变更已合并，但自动清理未完成'
}
