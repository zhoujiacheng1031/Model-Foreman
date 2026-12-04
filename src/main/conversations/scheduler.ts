import { ForemanDatabase } from '../storage/database'
import type { RunSummary } from '../../shared/contracts'
import { ConversationCapacityError, defaultConversationPolicy } from './policy'

const active = (run: RunSummary) => ['queued','planning','implementing','verifying','reviewing'].includes(run.status)
export function assertConversationCapacity(db: ForemanDatabase, owner: string, excludedRunId?: string) {
  const policy=db.getConversation(owner)?.policy??defaultConversationPolicy
  const waiting=new Set(db.conversationJobs(owner).filter(job=>job.state==='waiting').map(job=>job.runId))
  if(db.conversationRuns(owner).filter(run=>run.id!==excludedRunId&&!waiting.has(run.id)&&active(run)).length>=policy.maxConcurrentRuns)throw new ConversationCapacityError('并发任务已达对话上限，请等待其他任务到达批准点或结束后继续')
}
export function assertConversationSlot(db: ForemanDatabase, runId: string) {
  const owner = db.conversationForRun(runId)
  if (!owner || runId.startsWith('conversation:')) return
  const waiting = new Set(db.conversationJobs(owner).filter(job => job.state === 'waiting').map(job => job.runId))
  if (waiting.has(runId)) throw new ConversationCapacityError('该任务仍在委派队列，请等待调度后再操作')
  assertConversationCapacity(db,owner,runId)
}
export class ConversationScheduler {
  private ticking = false
  private timer?: ReturnType<typeof setInterval>
  constructor(private readonly db: ForemanDatabase, private readonly startStored: (id: string) => unknown) {}
  start() { if (!this.timer) { this.tick(); this.timer = setInterval(() => this.tick(),1000) } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined }
  assertSlot(runId: string) {
    assertConversationSlot(this.db, runId)
  }
  tick() {
    if (this.ticking) return
    this.ticking = true
    try {
      const jobs = this.db.conversationJobs()
      for (const job of jobs) {
        if (job.state === 'waiting') continue
        const run = this.db.getRunSummary(job.runId)
        const state = !run || run.status === 'cancelled' || run.resolution === 'discarded' ? 'cancelled' : run.status === 'completed' ? 'completed' : run.status === 'failed' ? 'failed' : run.status === 'paused' ? 'paused' : 'running'
        if (job.state !== state) this.db.saveConversationJob({ ...job, state, message: state === 'paused' ? run?.error || '任务暂停，等待明确恢复' : undefined })
      }
      for (const job of this.db.conversationJobs().filter(job => job.state === 'waiting')) {
        const run = this.db.getRunSummary(job.runId)
        if (!run || run.status !== 'queued' || run.executionWorkspace || run.checkpointPhase) { this.db.saveConversationJob({ ...job, state: 'paused', message: '队列任务状态已变化，请检查后明确处理' }); continue }
        const usage = this.db.conversationUsage(job.conversationId)
        if (usage.blockedReason) { this.db.saveConversationJob({ ...job, message: usage.blockedReason }); continue }
        const policy = this.db.getConversation(job.conversationId)?.policy ?? defaultConversationPolicy
        const waiting = new Set(this.db.conversationJobs(job.conversationId).filter(value => value.state === 'waiting').map(value => value.runId))
        const occupied = this.db.conversationRuns(job.conversationId).filter(value => !waiting.has(value.id) && active(value)).length
        if (occupied >= policy.maxConcurrentRuns) continue
        this.db.saveConversationJob({ ...job, state: 'running', message: undefined })
        try { this.startStored(job.runId) }
        catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          this.db.updateRun(job.runId, { status: 'paused', checkpointPhase: 'planning', error: `委派启动未确认，任务保留，请检查后恢复：${message}` })
          this.db.saveConversationJob({ ...job, state: 'paused', message })
        }
      }
    } finally { this.ticking = false }
  }
}
