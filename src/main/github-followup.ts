import type { GitHubDeliveryStatus, GitHubFollowup, RepositoryInspection, RunSummary } from '../shared/contracts'
import { checkOutcome, githubFeedbackKeys, githubRepairDraft, latestBranchWorkflows, sameCommit } from '../shared/github-feedback'
import { ForemanDatabase } from './storage/database'
import { assertConversationCapacity } from './conversations/scheduler'

interface Source {
  inspect(workspace: string): Promise<RepositoryInspection>
  inspectGitHubDelivery(workspace: string): Promise<GitHubDeliveryStatus>
  readGitHubRepairFeedback(workspace: string): Promise<GitHubDeliveryStatus>
}
interface Starter { startStored(runId: string): RunSummary }

export class GitHubFollowupRuntime {
  private readonly busy = new Set<string>()
  private readonly revisions = new Map<string, number>()
  private timer?: ReturnType<typeof setInterval>
  constructor(private readonly db: ForemanDatabase, private readonly source: Source, private readonly starter: Starter) {}

  get(workspace: string) { return this.db.getGitHubFollowup(workspace) }
  async start(workspace: string, maxAttempts = 3): Promise<GitHubFollowup> {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) throw new Error('自动修复轮次必须为 1–5')
    if (this.busy.has(workspace)) throw new Error('正在检查自动跟进状态，请稍后重试')
    const revision = this.bump(workspace)
    const [repository, delivery] = await Promise.all([this.source.inspect(workspace), this.source.inspectGitHubDelivery(workspace)])
    if (revision !== this.revisions.get(workspace)) throw new Error('跟进操作已变化，请重新检查')
    this.validate(repository, delivery)
    const previous = this.get(workspace)
    if (previous?.enabled) return previous
    const run = previous?.runId ? this.db.getRun(previous.runId)?.run : undefined
    if (run && (run.resolution ?? 'open') === 'open' && (previous?.branch !== repository.branch || previous?.repository !== delivery.repository)) throw new Error('请先处理此前的修复任务，再切换跟进分支')
    const continuing = Boolean(run && (run.resolution ?? 'open') === 'open')
    if (continuing && !sameCommit(previous?.expectedHead, repository.fullHead ?? repository.head)) throw new Error('此前修复任务尚未交付且源项目 HEAD 已变化，请先处理原任务')
    const watch: GitHubFollowup = { version: previous?.version ?? 0, workspace, repository: delivery.repository!, branch: repository.branch!, expectedHead: repository.fullHead ?? repository.head!,
      enabled: true, status: 'watching', maxAttempts, attempts: continuing ? previous?.attempts ?? 0 : 0,
      runId: continuing ? run?.id : undefined, runHistory: previous?.runHistory ?? [], consumed: continuing ? previous?.consumed ?? [] : [], message: '自动跟进已开启，将按当前审批设置创建修复任务；交付和推送仍需确认。', updatedAt: new Date().toISOString() }
    this.db.saveGitHubFollowup(watch)
    await this.tick(workspace)
    return this.get(workspace)!
  }

  stop(workspace: string) {
    this.bump(workspace)
    const watch = this.get(workspace)
    if (watch) this.save(watch, { enabled: false, status: 'stopped', message: '自动跟进已停止，已创建的任务和文件保留。' })
    return this.get(workspace)
  }

  startScheduler(intervalMs = 30_000) {
    if (this.timer) return
    void this.tickAll()
    this.timer = setInterval(() => void this.tickAll(), intervalMs)
  }
  stopScheduler() { if (this.timer) clearInterval(this.timer); this.timer = undefined; for (const watch of this.db.listGitHubFollowups()) this.bump(watch.workspace) }
  private async tickAll() { await Promise.allSettled(this.db.listGitHubFollowups().filter(watch => watch.enabled).map(watch => this.tick(watch.workspace))) }

  async tick(workspace: string): Promise<void> {
    if (this.busy.has(workspace)) return
    const watch = this.get(workspace)
    if (!watch?.enabled) return
    this.busy.add(workspace)
    const revision = this.revisions.get(workspace) ?? 0
    const current = () => { const latest = this.get(workspace); return latest?.enabled && latest.version === watch.version && (this.revisions.get(workspace) ?? 0) === revision }
    try {
      const run = watch.runId ? this.db.getRun(watch.runId)?.run : undefined
      const repository = await this.source.inspect(workspace)
      if (!current()) return
      if (!repository.connected || repository.detached || repository.branch !== watch.branch || repository.remoteWebUrl?.toLowerCase() !== `https://github.com/${watch.repository}`.toLowerCase()) return this.save(watch, { enabled: false, status: 'paused', message: '仓库、远端或分支已变化，自动跟进已暂停；请在新上下文中重新开启。' })
      const head = repository.fullHead ?? repository.head
      const delivered = run?.resolution === 'merged' ? run.deliveryEvidence?.commit : undefined
      if (delivered && sameCommit(head, delivered)) watch.expectedHead = delivered
      if (!sameCommit(head, watch.expectedHead)) return this.save(watch, { enabled: false, status: 'paused', message: '源项目 HEAD 已发生非本轮交付的变化，自动跟进已暂停。' })
      if (watch.runId && !run) return this.save(watch, { status: 'blocked', message: '关联修复任务已不存在，请停止跟进并检查记录。' })
      if (run) {
        if (['queued','planning','implementing','verifying','reviewing','awaiting_approval','awaiting_review_approval'].includes(run.status)) return this.save(watch, { status: 'repairing', message: ['awaiting_approval','awaiting_review_approval'].includes(run.status) ? '修复任务等待批准，请打开任务检查。' : '修复任务进行中，保留当前轮次，不重复启动。' })
        if (run.status === 'paused') return this.save(watch, { status: 'paused', message: '修复任务已暂停，请打开任务处理后明确恢复。' })
        if (['failed','cancelled'].includes(run.status) || run.resolution === 'discarded') return this.save(watch, { status: 'blocked', message: '修复任务失败、取消或放弃，现场已保留；不会自动重试用户中止的任务。' })
        if (run.status === 'completed' && (run.resolution ?? 'open') === 'open') return this.save(watch, { status: 'awaiting_delivery', message: '修复已通过审核，请在任务交付向导中检查并合并。' })
      }
      const delivery = await this.source.inspectGitHubDelivery(workspace)
      if (!current()) return
      if (!delivery.authenticated || delivery.errors?.length || delivery.repository?.toLowerCase() !== watch.repository.toLowerCase()) return this.save(watch, { status: 'watching', message: delivery.errors?.join('；') || delivery.message || 'GitHub 状态暂不可用，将在下次检查重试。' })
      const pr = delivery.pullRequest
      const ownedPr = pr && (!pr.headRepository || pr.headRepository.toLowerCase() === watch.repository.toLowerCase()) ? pr : undefined
      if (ownedPr && sameCommit(ownedPr.headCommit, head) && ownedPr.state.toUpperCase() !== 'OPEN') return this.save(watch, { enabled: false, status: ownedPr.state.toUpperCase() === 'MERGED' ? 'passed' : 'stopped', message: 'PR 已合并或关闭，自动跟进已停止。' })
      if (!sameCommit(delivery.remoteHead, head) || (pr && !sameCommit(pr.headCommit, head))) return this.save(watch, { status: 'awaiting_push', message: '请预览并确认推送；远端分支或 PR 尚未对应当前本地提交。' })
      const keys = githubFeedbackKeys(repository, delivery)
      const fresh = keys.filter(key => !watch.consumed.includes(key))
      if (fresh.length) {
        if (!repository.clean) return this.save(watch, { status: 'watching', message: '源项目有未提交改动，自动修复等待你处理这些改动。' })
        if (watch.attempts >= watch.maxAttempts) return this.save(watch, { status: 'blocked', message: `已达到 ${watch.maxAttempts} 轮自动修复上限，请检查剩余问题。` })
        const feedback = await this.source.readGitHubRepairFeedback(workspace)
        const latest = await this.source.inspect(workspace)
        if (!current()) return
        if (!sameCommit(latest.fullHead ?? latest.head, head) || latest.branch !== watch.branch || latest.remoteWebUrl !== repository.remoteWebUrl || !latest.clean) return this.save(watch, { enabled: false, status: 'paused', message: '创建修复前仓库状态已变化，自动跟进已暂停。' })
        if (!sameCommit(feedback.remoteHead, latest.fullHead ?? latest.head) || (feedback.pullRequest && !sameCommit(feedback.pullRequest.headCommit, latest.fullHead ?? latest.head))) return this.save(watch, { status: 'awaiting_push', message: '创建修复前远端提交已变化，本次不启动；请检查本地与远端版本。' })
        const latestKeys = githubFeedbackKeys(latest, feedback).filter(key => !watch.consumed.includes(key))
        const draft = githubRepairDraft(latest, feedback)
        if (!draft || !latestKeys.length || feedback.errors?.length) return this.save(watch, { status: 'watching', message: '反馈已更新或读取不完整，本次不启动修复。' })
        const owner=this.db.conversationResourceOwner('followup',workspace)
        if(owner){
          const previous=new Set(watch.runHistory)
          if(this.db.conversationRuns(owner).some(run=>!previous.has(run.id)&&(run.resolution??'open')==='open'))return this.save(watch,{status:'watching',message:'对话中已有未交付任务，自动修复等待原任务处理，避免并行修改未声明的文件范围。'})
          assertConversationCapacity(this.db,owner)
        }
        const next = this.db.createGitHubRepair(watch, draft, latestKeys)
        try { this.starter.startStored(next.id) }
        catch (error) {
          const message = `修复启动失败，任务已保留：${error instanceof Error ? error.message : String(error)}`
          this.db.updateRun(next.id, { status: 'failed', error: message })
          this.save(this.get(workspace)!, { status: 'blocked', message })
        }
        return
      }
      const matching = delivery.workflowRuns.filter(value => value.branch === watch.branch && sameCommit(value.headCommit, head))
      const currentPr = ownedPr && sameCommit(ownedPr.headCommit, head) && ownedPr.headRefName === watch.branch ? ownedPr : undefined
      const checks = [...latestBranchWorkflows(matching, watch.branch), ...(currentPr?.checks ?? [])]
      const positive = checks.some(check => checkOutcome(check.status, check.conclusion) === 'passed')
        && checks.every(check => checkOutcome(check.status, check.conclusion) === 'passed' || ['neutral','skipped'].includes(check.conclusion?.toLowerCase() ?? ''))
      const reviewClear = !currentPr || (!['CHANGES_REQUESTED','REVIEW_REQUIRED'].includes(currentPr.reviewDecision ?? '') && !currentPr.reviews?.some(review => review.state === 'CHANGES_REQUESTED') && !currentPr.comments?.some(comment => !comment.outdated) && !['DIRTY','CONFLICTING'].includes(currentPr.mergeStateStatus ?? ''))
      this.save(watch, { status: positive && reviewClear ? 'passed' : 'waiting_ci', message: positive && reviewClear ? '当前提交的 CI 与已读取评审状态通过，继续监视新反馈。' : '等待当前提交的 CI 或评审更新；已处理反馈不重复启动修复。' })
    } catch (error) {
      if (current()) this.save(watch, { status: 'watching', message: `跟进检查失败，将在下次重试：${error instanceof Error ? error.message : String(error)}` })
    } finally { this.busy.delete(workspace) }
  }

  private bump(workspace: string) { const next = (this.revisions.get(workspace) ?? 0) + 1; this.revisions.set(workspace, next); return next }
  private save(watch: GitHubFollowup, patch: Partial<GitHubFollowup>) { this.db.saveGitHubFollowup({ ...watch, ...patch, updatedAt: new Date().toISOString() }) }
  private validate(repository: RepositoryInspection, delivery: GitHubDeliveryStatus) {
    if (!repository.connected || repository.detached || !repository.head || !repository.branch || !delivery.authenticated || delivery.errors?.length || repository.remoteWebUrl !== `https://github.com/${delivery.repository}`) throw new Error('请先连接当前分支的 GitHub 仓库并取得完整状态。')
  }
}
