import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import type { GoalCommand, GoalDetail, GoalInput, GoalTask } from '../../shared/contracts'
import { ForemanDatabase } from '../storage/database'
import { Orchestrator } from '../orchestrator'
import { DeliveryService } from '../delivery'
import { ensureWorkspaceBaseline } from '../workspace/bootstrap'
import { workspaceContentTree } from '../workspace/content-tree'
import { reviewDeliveryBlockers } from '../../shared/review-policy'
import { goalBudgetExceeded } from './budget'
import { RunOperationBusyError, runOperations } from '../run-operations'
import { assertConversationCapacity } from '../conversations/scheduler'
import { ConversationBudgetError, ConversationCapacityError, defaultConversationPolicy } from '../conversations/policy'

export type WorkspaceFingerprint = (workspace: string) => Promise<string>

export class GoalRuntime {
  private readonly ticking = new Set<string>()
  constructor(private readonly db: ForemanDatabase, private readonly orchestrator: Orchestrator, private readonly delivery: DeliveryService, private readonly fingerprint: WorkspaceFingerprint = gitFingerprint) {}

  async create(input: GoalInput): Promise<GoalDetail> {
    const detail = this.db.createGoal(input, await this.fingerprint(input.workspace))
    await this.tick(detail.goal.id)
    return this.get(detail.goal.id)!
  }
  list() { return this.db.listGoals() }
  async approveConversationGoal(turnId:string) {
    const turn=this.db.getConversationTurn(turnId)
    if(!turn)throw new Error('消息不存在')
    const conversation=this.db.getConversation(turn.conversationId)!
    const detail=this.db.approveConversationGoal(turnId,await this.fingerprint(conversation.workspace))
    await this.tick(detail.goal.id)
    return this.required(detail.goal.id)
  }
  get(id: string) { return this.db.getGoal(id) }

  async pauseRun(runId: string): Promise<void> {
    const detail = this.db.getGoalForRun(runId)
    if (detail?.tasks.find(task => task.id === detail.goal.currentTaskId)?.runId === runId) {
      await this.command(detail.goal.id, 'pause')
    } else await this.orchestrator.pause(runId)
  }

  async resumeRun(runId: string, instructions = '') {
    const detail = this.db.getGoalForRun(runId)
    if (!detail) return this.orchestrator.resume(runId, instructions)
    if (detail.tasks.find(task => task.id === detail.goal.currentTaskId)?.runId !== runId) throw new Error('此任务已不是长期目标的当前任务，请在目标页面处理。')
    if (this.db.getRun(runId)?.run.status !== 'paused') throw new Error('任务当前不可恢复')
    const resumed = await this.command(detail.goal.id, 'resume', instructions)
    if (resumed.goal.status === 'failed') throw new Error(resumed.goal.terminalReason || '长期目标无法恢复')
    return this.db.getRun(runId)!.run
  }

  async command(id: string, command: GoalCommand, instructions = ''): Promise<GoalDetail> {
    if (this.ticking.has(id) && !['pause', 'cancel'].includes(command)) throw new Error('目标正在推进，请稍后重试。')
    const detail = this.required(id); const current = detail.tasks.find((task) => task.id === detail.goal.currentTaskId)
    if (command === 'pause') {
      this.db.updateGoal(id, { status: 'paused', terminalReason: '用户暂停' })
      if (current?.runId) { const run = this.db.getRun(current.runId)?.run; if (run && ['queued','planning','implementing','verifying','reviewing','awaiting_approval','awaiting_review_approval'].includes(run.status)) await this.orchestrator.pause(run.id) }
    } else if (command === 'cancel') {
      if (current?.runId && this.db.getRun(current.runId)?.run.status !== 'completed') this.orchestrator.cancel(current.runId)
      this.db.updateGoal(id, { status: 'cancelled', terminalReason: '用户取消' })
    } else if (command === 'revalidate') {
      for (const task of detail.tasks) if (task.status === 'completed' || task.status === 'invalidated') this.db.updateGoalTask(task.id, { status: task.order === 0 ? 'ready' : 'pending', runHistoryIds:[...new Set([...task.runHistoryIds,...(task.runId?[task.runId]:[])])], runId: undefined, evidence: undefined })
      this.db.updateGoal(id, { status: 'active', currentTaskId: undefined, terminalReason: '', workspaceFingerprint: await this.fingerprint(detail.goal.workspace) })
      await this.tick(id)
    } else if (command === 'replan') {
      if (!current || !['blocked','failed'].includes(current.status)) throw new Error('只有阻塞任务可以重新规划')
      this.db.updateGoalTask(current.id,{status:'ready',attempt:0,runHistoryIds:[...new Set([...current.runHistoryIds,...(current.runId?[current.runId]:[])])],runId:undefined,evidence:undefined})
      this.db.updateGoal(id,{status:'active',currentTaskId:undefined,iteration:detail.goal.iteration+1,terminalReason:'用户启动新的 Goal 规划循环'})
      await this.tick(id)
    } else {
      if (['completed', 'cancelled', 'blocked'].includes(detail.goal.status)) throw new Error('当前目标不可直接恢复，请检查目标状态或重新规划。')
      if (detail.tasks.some(task => task.status === 'invalidated')) throw new Error('已有任务证据因工作区变化失效，请先重新验证目标。')
      if (current?.runId) runOperations(this.db).assertRunAvailable(current.runId)
      this.db.updateGoal(id, { status: 'active', terminalReason: '' })
      await this.tick(id, instructions)
    }
    return this.required(id)
  }

  async tick(id: string, resumeInstructions?: string): Promise<void> {
    if (this.ticking.has(id)) return
    this.ticking.add(id)
    try { await this.advance(id, resumeInstructions) } finally { this.ticking.delete(id) }
  }

  private async advance(id: string, resumeInstructions?: string): Promise<void> {
    let detail = this.required(id); const goal = detail.goal
    if (['paused','blocked','completed','failed','cancelled'].includes(goal.status)) return
    const budgetFailure = goalBudgetExceeded(goal)
    if (budgetFailure) return this.failGoal(id, budgetFailure)

    const current = detail.tasks.find((task) => task.id === goal.currentTaskId)
    if (current?.runId) {
      const run = this.db.getRun(current.runId)?.run
      if (!run) return this.block(id, current, '关联任务记录丢失')
      if (run.status === 'paused') {
        if (resumeInstructions === undefined) {
          this.db.updateGoal(id, { status: 'paused', terminalReason: `当前任务已暂停：${run.error || '等待用户明确恢复'}` })
          return
        }
        const resumed = this.orchestrator.resume(run.id, resumeInstructions, true)
        const waiting = ['awaiting_approval', 'awaiting_review_approval'].includes(resumed.status)
        this.db.updateGoalTask(current.id, { status: waiting ? 'waiting_approval' : 'running' })
        this.db.updateGoal(id, { status: waiting ? 'waiting_approval' : 'active', terminalReason: '' })
        return
      }
      if (run.status === 'awaiting_approval' || run.status === 'awaiting_review_approval') { this.db.updateGoalTask(current.id, { status: 'waiting_approval' }); this.db.updateGoal(id, { status: 'waiting_approval' }); return }
      if (['queued','planning','implementing','verifying','reviewing'].includes(run.status)) return
      if (run.status === 'completed') {
        const blockers = reviewDeliveryBlockers(run)
        if (blockers.length) return this.block(id, current, `长期目标的交付证据不足：${blockers.join(' ')}`)
        if(this.db.conversationResourceOwner('goal',id)&&(run.resolution??'open')==='open') {
          this.db.updateGoalTask(current.id,{status:'waiting_approval'})
          this.db.updateGoal(id,{status:'waiting_approval',terminalReason:'当前任务已通过验收，等待用户在对话交付向导中确认本地合并。'})
          return
        }
        try {
          const merged = (run.resolution ?? 'open') === 'open' ? await this.delivery.merge(run.id) : run
          const evidence = { runId: run.id, commit: merged.verification?.commit, workspaceFingerprint: merged.verification?.workspaceFingerprint, verificationStatus: merged.verification?.status, reviewerVerdict: merged.reviewDecision?.verdict, merged: (this.db.getRun(run.id)?.run.resolution === 'merged') }
          if (!evidence.merged || evidence.verificationStatus !== 'passed' || evidence.reviewerVerdict !== 'approved') return this.block(id, current, '完成证据不满足 Goal 裁决规则')
          this.db.updateGoalTask(current.id, { status: 'completed', evidence })
          const workspaceFingerprint = await this.fingerprint(goal.workspace)
          const latest = this.required(id).goal
          const advancing = ['active', 'waiting_approval'].includes(latest.status)
          this.db.updateGoal(id, { iteration: goal.iteration + 1, currentTaskId: undefined,
            status: advancing ? 'active' : latest.status, workspaceFingerprint,
            terminalReason: advancing ? '' : latest.terminalReason })
          if (!this.canAdvance(id)) return
          detail = this.required(id)
        } catch (error) { if (error instanceof RunOperationBusyError) return; return this.block(id, current, `自动交付失败：${message(error)}`) }
      } else if (['failed','cancelled'].includes(run.status)) {
        if (current.attempt < current.maxAttempts) {
          if (run.status === 'failed' && goal.workspaceFingerprint === await this.fingerprint(goal.workspace)) {
            if (!this.canAdvance(id)) return
            const recovery = await this.orchestrator.getRecovery(run.id, true)
            if (recovery.available && recovery.failureAt) {
              try {
                if (!['active', 'waiting_approval'].includes(this.required(id).goal.status)) return
                await this.orchestrator.recover(run.id, recovery.failureAt, true)
                this.db.updateGoalTask(current.id, { status: 'running', attempt: current.attempt + 1 })
                const latest = this.required(id).goal
                const advancing = ['active', 'waiting_approval'].includes(latest.status)
                this.db.updateGoal(id, { status: advancing ? 'active' : latest.status, iteration: goal.iteration + 1,
                  terminalReason: advancing ? `第 ${current.attempt + 1} 次尝试：从失败检查点继续，复用已有产出` : latest.terminalReason })
                return
              } catch (error) { if (error instanceof RunOperationBusyError) return; return this.block(id, current, `恢复前检查失败：${message(error)}`) }
            }
          }
          if (!this.canAdvance(id)) return
          this.db.updateGoalTask(current.id, { status: 'ready', runHistoryIds:[...new Set([...current.runHistoryIds,run.id])], runId: undefined })
          this.db.updateGoal(id, { currentTaskId: undefined, status: 'active', iteration: goal.iteration + 1, terminalReason: `任务失败，准备第 ${current.attempt + 1} 次重试` })
          detail = this.required(id)
        } else return this.block(id, current, `任务已达到最大尝试次数：${run.error ?? run.status}`)
      }
    }

    const completed = new Set(detail.tasks.filter((task) => task.status === 'completed').map((task) => task.id))
    const observed = await this.fingerprint(detail.goal.workspace)
    if (!['active', 'waiting_approval'].includes(this.required(id).goal.status)) return
    if (detail.goal.workspaceFingerprint && observed !== detail.goal.workspaceFingerprint) {
      for (const task of detail.tasks.filter((item) => item.status === 'completed')) this.db.updateGoalTask(task.id, { status: 'invalidated' })
      this.db.updateGoal(id, { status: 'paused', terminalReason: '检测到 Foreman 之外的工作区变化；已完成证据需要重新验证' }); return
    }

    if (detail.tasks.every((task) => task.status === 'completed')) {
      const valid = detail.tasks.every((task) => task.evidence?.merged && task.evidence.reviewerVerdict === 'approved' && task.evidence.verificationStatus === 'passed')
      return valid ? void this.db.updateGoal(id, { status: 'completed', currentTaskId: undefined, terminalReason: '全部成功标准均有已合并的审核与验证证据' }) : this.failGoal(id, '最终证据审计失败')
    }

    for (const task of detail.tasks.filter((item) => item.status === 'pending' && item.dependencies.every((dependency) => completed.has(dependency)))) this.db.updateGoalTask(task.id, { status: 'ready' })
    detail = this.required(id)
    if (!['active', 'waiting_approval'].includes(detail.goal.status)) return
    const latestBudgetFailure = goalBudgetExceeded(detail.goal)
    if (latestBudgetFailure) return this.failGoal(id, latestBudgetFailure)
    const next = detail.tasks.filter((task) => task.status === 'ready').sort((a,b) => a.order - b.order)[0]
    if (!next) return this.db.updateGoal(id, { status: 'blocked', terminalReason: '任务图没有可运行节点，可能存在未满足依赖' })
    const owner=this.db.conversationResourceOwner('goal',id)
    if(owner) {
      try {
        const usage=this.db.conversationUsage(owner),policy=this.db.getConversation(owner)?.policy??defaultConversationPolicy
        if(usage.blockedReason)throw new ConversationBudgetError(usage.blockedReason)
        if(usage.tasks>=policy.maxTasks)throw new ConversationBudgetError('对话任务总数已达上限，请调整预算后明确恢复目标。')
        const ownRuns=new Set(detail.tasks.flatMap(task=>[...task.runHistoryIds,...(task.runId?[task.runId]:[])]))
        if(this.db.conversationRuns(owner).some(run=>!ownRuns.has(run.id)&&(run.resolution??'open')==='open')){this.db.updateGoal(id,{terminalReason:'等待对话中的其他未交付任务处理，避免并行修改未声明的文件范围。'});return}
        assertConversationCapacity(this.db,owner)
      }catch(error){
        if(error instanceof ConversationCapacityError){this.db.updateGoal(id,{terminalReason:error.message});return}
        if(error instanceof ConversationBudgetError){this.db.updateGoal(id,{status:'paused',terminalReason:error.message});return}
        throw error
      }
    }
    const run = this.db.createRun({ title: `${goal.title} · ${next.title}`, objective: next.objective, workspace: goal.workspace })
    this.db.updateGoalTask(next.id, { status: 'running', runId: run.id, attempt: next.attempt + 1 })
    this.db.updateGoal(id, { status: 'active', currentTaskId: next.id, terminalReason: '' })
    try { this.orchestrator.startStored(run.id) }
    catch(error){this.db.updateRun(run.id,{status:'paused',checkpointPhase:'planning',error:message(error)});this.db.updateGoal(id,{status:'paused',terminalReason:message(error)})}
  }

  private required(id: string) { const detail = this.db.getGoal(id); if (!detail) throw new Error('Goal 不存在'); return detail }
  private canAdvance(id: string) { return ['active', 'waiting_approval'].includes(this.required(id).goal.status) }
  private failGoal(id: string, reason: string) { this.db.updateGoal(id, { status: 'failed', terminalReason: reason }) }
  private block(id: string, task: GoalTask, reason: string) { if (!this.canAdvance(id)) return; this.db.updateGoalTask(task.id, { status: 'blocked' }); this.db.updateGoal(id, { status: 'blocked', terminalReason: reason }) }
}

export class DurableScheduler {
  private timer?: ReturnType<typeof setInterval>
  constructor(private readonly runtime: GoalRuntime, private readonly intervalMs = 1500) {}
  start(): void { if (this.timer) return; void this.tick(); this.timer = setInterval(() => void this.tick(), this.intervalMs) }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined }
  async tick(): Promise<void> { for (const goal of this.runtime.list().filter((item) => ['active','waiting_approval'].includes(item.status))) await this.runtime.tick(goal.id) }
}

async function gitFingerprint(workspace: string): Promise<string> {
  const baseline = await ensureWorkspaceBaseline(workspace)
  return createHash('sha256').update(await capture(baseline.repository, ['rev-parse','HEAD'])).update(await capture(baseline.repository, ['status','--porcelain=v1','-z'])).update(await capture(baseline.repository, ['diff','--cached','--binary','--no-ext-diff','--no-textconv','HEAD'])).update(await workspaceContentTree(baseline.repository)).digest('hex')
}
function capture(cwd: string, args: string[]): Promise<Buffer> { return new Promise((resolve,reject) => { const child=spawn('git',args,{cwd}); const chunks:Buffer[]=[]; child.stdout.on('data',(chunk:Buffer)=>chunks.push(chunk)); child.on('error',reject); child.on('close',(code)=>code===0?resolve(Buffer.concat(chunks)):reject(new Error(`git ${args[0]} exited ${code}`))) }) }
function message(error: unknown) { return error instanceof Error ? error.message : String(error) }
