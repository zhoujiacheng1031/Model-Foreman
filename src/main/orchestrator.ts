import { randomUUID } from 'node:crypto'
import type { AgentTask } from '../shared/contracts'
import { ParallelRunner } from './parallel/parallel-runner'
import type { AppSettings, ExecutionContract, ImplementationReport, ReviewDecision, RoleKey, RunCommand, RunEvent, RunStageMetric, RunStatus, RunSummary, TaskInput, VerificationReport } from '../shared/contracts'
import { ExecutorRegistry } from './executors/registry'
import { ForemanDatabase } from './storage/database'
import type { WorkspaceManager } from './workspace/types'
import type { MemoryModule } from './memory/types'
import { ForemanMemoryModule } from './memory/memory-module'
import { RoleProtocol, executionContractSchema } from './protocols/role-protocol'
import type { VerificationModule } from './verification/types'
import { LocalVerificationModule } from './verification/local-verification'
import { resolveVerificationCommands } from './verification/command-plan'
import { ModelPreflightError, ModelRuntimeGate } from './model-runtime'
import { RunRecovery } from './run-recovery'
import { reviewDeliveryBlockers } from '../shared/review-policy'
import { workflowRoles } from '../shared/task-workflow'
import { goalBudgetExceeded } from './goals/budget'
import { runOperations } from './run-operations'
import { ConversationBudgetError, ConversationCapacityError } from './conversations/policy'
import { assertConversationScope } from './conversations/scope'

type EventSink = (event: RunEvent) => void

export class Orchestrator {
  private readonly cancelled = new Set<string>()
  private readonly paused = new Set<string>()
  private readonly active = new Set<string>()
  private readonly recovering = new Set<string>()
  private readonly recovery = new RunRecovery()

  constructor(
    private readonly database: ForemanDatabase,
    private readonly executors: ExecutorRegistry,
    private readonly workspaces: WorkspaceManager,
    private readonly sink: EventSink,
    private readonly memory: MemoryModule = new ForemanMemoryModule(database),
    private readonly protocol = new RoleProtocol(),
    private readonly verification: VerificationModule = new LocalVerificationModule(),
    private readonly modelRuntime = new ModelRuntimeGate(executors)
  ) {}

  start(input: TaskInput): RunSummary {
    const created = this.database.createRun(input)
    return this.startStored(created.id)
  }

  startStored(runId: string): RunSummary {
    const created = this.requireRun(runId)
    if (created.status !== 'queued' || created.executionWorkspace || created.checkpointPhase) throw new Error('任务不处于首次启动状态')
    this.executors.assertCanExecute(runId)
    const settings = this.database.getSettings()
    const policy = settings.execution ?? { maxParallelAgents: 1, agents: [] }
    this.database.updateRun(created.id, { executionModels: created.executionModels ?? settings.roles,
      executionPolicy: created.executionModels && created.executionPolicy ? created.executionPolicy : { ...policy, maxParallelAgents: created.workflow === 'quick' ? 1 : policy.maxParallelAgents, agents: policy.agents.length ? policy.agents : [settings.roles.implementer] } })
    const run = this.requireRun(created.id)
    this.launch(run.id, () => this.plan(run))
    return run
  }

  approve(runId: string): RunSummary {
    runOperations(this.database).assertRunAvailable(runId)
    const detail = this.database.getRun(runId)
    if (!detail) throw new Error('任务不存在')
    const run = detail.run
    if (run.status !== 'awaiting_approval' || !run.contract) throw new Error('当前任务不在等待合同批准状态')
    if (run.contract.steps.some((step) => step.status !== 'approved')) throw new Error('请先逐步批准执行合同中的全部步骤')
    if (this.active.has(runId)) throw new Error('任务已经在运行')
    this.assertGoalAllowsWork(runId)
    const contract = run.contract
    this.database.updateRun(runId, { contract, plan: JSON.stringify(contract, null, 2), status: 'queued', checkpointPhase: 'implementing', error: '', pauseReason: null })
    const updated = this.database.getRun(runId)!.run
    this.launch(runId, () => this.implement(updated))
    return updated
  }

  async command(runId: string, command: RunCommand): Promise<RunSummary> {
    runOperations(this.database).assertRunAvailable(runId)
    if (command.type === 'pause') {
      await this.pause(runId)
      return this.requireRun(runId)
    }
    if (command.type === 'resume') return this.resume(runId, command.instructions)
    if (command.type === 'cancel') {
      this.cancel(runId)
      return this.requireRun(runId)
    }
    if (command.type === 'approve_plan') {
      const run = this.requireRun(runId)
      if (run.status !== 'awaiting_approval') throw new Error('当前任务不在等待规划批准状态')
      this.assertGoalAllowsWork(runId)
      const contract = executionContractSchema.parse(command.contract)
      const approved = { ...contract, steps: contract.steps.map((step) => ({ ...step, status: 'approved' as const })) }
      this.database.updateRun(runId, { contract: approved, plan: JSON.stringify(approved, null, 2), additionalInstructions: appendInstructions(run.additionalInstructions, command.feedback),
        status: 'queued', checkpointPhase: 'implementing', error: '' })
      const updated = this.requireRun(runId)
      this.emit(runId, 'queued', 'status', '规划已保存并批准，准备进入执行阶段')
      this.launch(runId, () => this.implement(updated))
      return updated
    }
    if (command.type === 'replan') {
      const run = this.requireRun(runId)
      if (run.status !== 'awaiting_approval') throw new Error('当前任务不在等待规划批准状态')
      if (!command.feedback.trim()) throw new Error('重做规划前请填写补充意见')
      this.assertGoalAllowsWork(runId)
      this.database.updateRun(runId, { status: 'queued', checkpointPhase: 'planning', additionalInstructions: appendInstructions(run.additionalInstructions, command.feedback), error: '' })
      const updated = this.requireRun(runId)
      this.emit(runId, 'queued', 'status', '已记录补充意见，正在重做规划')
      this.launch(runId, () => this.plan(updated))
      return updated
    }
    const run = this.requireRun(runId)
    if (command.type === 'refresh_source') {
      runOperations(this.database).assertIdle(runId)
      if (run.status !== 'completed' || (run.resolution ?? 'open') !== 'open' || !run.implementationReport || !this.workspaces.refreshSource) throw new Error('只有待交付任务可以更新基线并重新验收')
      this.assertGoalAllowsWork(runId)
      await assertConversationScope(run)
      this.database.invalidateRunEvidence(runId,false)
      this.database.updateRun(runId,{status:'queued',checkpointPhase:'verifying',error:''})
      this.launch(runId,async()=>{
        const refreshed=await this.workspaces.refreshSource!(run)
        this.assertActive(runId)
        this.database.updateRun(runId,{baseCommit:refreshed.baseCommit,status:'queued',checkpointPhase:'verifying'})
        this.emit(runId,'queued','status','已在任务工作区更新源分支基线，源项目未修改；正在重新验证与审核。')
        await this.implement(this.requireRun(runId))
      })
      return this.requireRun(runId)
    }
    if (command.type === 'reverify') {
      if (!['awaiting_review_approval', 'completed'].includes(run.status) || (run.resolution ?? 'open') !== 'open') throw new Error('只有等待审核或待交付任务可以重新验证')
      if (!run.implementationReport) throw new Error('缺少实现报告，请先返工')
      if (this.active.has(runId)) throw new Error('任务已经在运行')
      this.assertGoalAllowsWork(runId)
      this.database.invalidateRunEvidence(runId, false)
      this.database.updateRun(runId, { status: 'queued', checkpointPhase: 'verifying', error: '' })
      this.emit(runId, 'queued', 'status', '保留实现产出，重新执行独立验证与审核')
      this.launch(runId, () => this.implement(this.requireRun(runId)))
      return this.requireRun(runId)
    }
    if (run.status !== 'awaiting_review_approval' || !run.reviewDecision) throw new Error('当前任务不在等待审核批准状态')
    if (command.type === 'approve_review') {
      await assertConversationScope(run)
      return this.complete(run, 'manual', command.acceptSkippedVerification === true)
    }
    const feedback = command.feedback?.trim() || run.reviewDecision.summary
    return this.startRework(run, feedback)
  }

  updateContract(runId: string, contract: ExecutionContract): RunSummary {
    runOperations(this.database).assertRunAvailable(runId)
    const run = this.database.getRun(runId)?.run
    if (!run || run.status !== 'awaiting_approval') throw new Error('只有等待批准的执行合同可以编辑')
    const validated = executionContractSchema.parse(contract)
    this.database.updateRun(runId, { contract: validated, plan: JSON.stringify(validated, null, 2) })
    return this.database.getRun(runId)!.run
  }

  previewVerification(runId: string, contract?: ExecutionContract) {
    const run = this.requireRun(runId)
    const draft = executionContractSchema.parse(contract ?? run.contract)
    return resolveVerificationCommands(run.executionWorkspace ?? run.workspace, this.database.getSettings().verification,
      draft.steps.flatMap(step => step.verificationCommands))
  }

  isExecuting(runId: string): boolean { return this.active.has(runId) }

  supplement(runId: string, instructions: string): RunSummary {
    runOperations(this.database).assertIdle(runId)
    const run = this.requireRun(runId)
    if (!instructions.trim()) throw new Error('补充要求不能为空')
    if (run.status === 'paused') return this.resume(runId, instructions)
    if (run.status !== 'completed' || (run.resolution ?? 'open') !== 'open' || !run.contract) throw new Error('请先安全暂停任务后再补充要求')
    if (this.database.isRunReferencedByGoal(runId)) throw new Error('此任务属于长期目标，请通过目标运行控制补充要求')
    this.assertGoalAllowsWork(runId)
    this.database.invalidateRunEvidence(runId, true)
    this.database.updateRun(runId, { status: 'queued', checkpointPhase: 'implementing', additionalInstructions: appendInstructions(run.additionalInstructions, instructions.trim()),
      error: '', reviewAttempt: 0, executionPolicy: { maxParallelAgents: 1, agents: run.executionPolicy?.agents ?? [] } })
    this.emit(runId, 'queued', 'status', '对话补充要求已记录：保留现有文件，重新实现并验证；此前验收证据已失效。')
    const updated = this.requireRun(runId)
    this.launch(runId, () => this.implement(updated))
    return updated
  }

  async pause(runId: string): Promise<void> {
    runOperations(this.database).assertRunAvailable(runId)
    const run = this.database.getRun(runId)?.run
    if (!run || (!this.active.has(runId) && !['awaiting_approval', 'awaiting_review_approval'].includes(run.status))) throw new Error('任务当前不可暂停')
    this.paused.add(runId); this.executors.cancel(runId); this.verification.cancel(runId)
    this.database.updateRun(runId, { checkpointPhase: run.status === 'queued' ? run.checkpointPhase ?? 'queued' : run.status, status: 'paused', pauseReason: 'user', error: '任务已由用户中止；当前 worktree 和检查点已保留。' })
    this.emit(runId, 'paused', 'status', `任务已暂停，检查点位于 ${run.status}`)
    const started = Date.now()
    while (this.active.has(runId) && Date.now() - started < 2000) await new Promise((resolve) => setTimeout(resolve, 10))
  }

  resume(runId: string, instructions = '', fromGoal = false): RunSummary {
    runOperations(this.database).assertRunAvailable(runId)
    const run = this.database.getRun(runId)?.run
    if (!run || run.status !== 'paused') throw new Error('任务当前不可恢复')
    if (this.active.has(runId)) throw new Error('任务已经在运行')
    if (!fromGoal && this.database.isRunReferencedByGoal(runId)) throw new Error('此任务属于长期目标，请通过目标运行控制恢复，以保留预算约束。')
    this.assertGoalAllowsWork(runId, false)
    const supplement = instructions?.trim()
    const waiting = run.checkpointPhase === 'awaiting_approval' || run.checkpointPhase === 'awaiting_review_approval'
    if (waiting && !supplement) {
      this.paused.delete(runId)
      this.database.updateRun(runId, { status: run.checkpointPhase, error: '', pauseReason: null })
      this.emit(runId, run.checkpointPhase!, 'status', '已恢复原批准点，等待人工确认；未重新调用模型。')
      return this.requireRun(runId)
    }
    this.executors.assertCanExecute(runId)
    this.paused.delete(runId)
    const additionalInstructions = appendInstructions(run.additionalInstructions, supplement)
    const replan = Boolean(supplement && run.checkpointPhase === 'awaiting_approval')
    const reimplement = Boolean(supplement && run.contract && !replan && !['planning', 'queued'].includes(run.checkpointPhase ?? 'queued'))
    if (reimplement) this.database.invalidateRunEvidence(runId, true)
    this.database.updateRun(runId, { status: 'queued', additionalInstructions, error: '', pauseReason: null,
      ...(replan ? { checkpointPhase: 'planning' } : {}),
      ...(reimplement ? { checkpointPhase: 'implementing', reviewAttempt: 0, executionPolicy: { maxParallelAgents: 1, agents: run.executionPolicy?.agents ?? [] } } : {}) })
    if (reimplement) this.emit(runId, 'queued', 'status', '补充要求已记录：保留现有文件，由主执行者重新实现，再运行完整验证与审核；原 Agent 工作区保留。')
    const updated = this.database.getRun(runId)!.run
    const checkpoint = updated.checkpointPhase
    if (!updated.contract || checkpoint === 'planning' || checkpoint === 'queued') this.launch(runId, () => this.plan(updated))
    else this.launch(runId, () => this.implement(updated))
    return updated
  }

  async getRecovery(runId: string, fromGoal = false) {
    const plan = await this.recovery.inspect(this.requireRun(runId))
    if (!fromGoal && this.database.isRunReferencedByGoal(runId)) {
      plan.available = false
      plan.reason = '此任务属于长期目标，请在目标页面继续处理或重新规划，以保留预算与尝试次数约束。'
    }
    return plan
  }

  async recover(runId: string, failureAt: string, fromGoal = false): Promise<RunSummary> {
    runOperations(this.database).assertRunAvailable(runId)
    if (this.active.has(runId) || this.recovering.has(runId)) throw new Error('任务已经在运行或检查恢复条件')
    this.recovering.add(runId)
    try {
      const plan = await this.getRecovery(runId, fromGoal)
      if (!plan.available) throw new Error(plan.reason)
      const run = this.requireRun(runId)
      runOperations(this.database).assertRunAvailable(runId)
      if ((run.resolution ?? 'open') !== 'open') throw new Error('任务已经交付或放弃，不能从原检查点恢复。')
      if (!failureAt || run.status !== 'failed' || run.failure?.at !== failureAt || plan.failureAt !== failureAt) throw new Error('失败检查点已变化，请重新检查恢复条件')
      this.assertGoalAllowsWork(runId)
      this.database.beginRecovery(runId, failureAt, plan.phase,
        run.agentTasks?.map((task) => task.status === 'failed' || task.status === 'running' ? { ...task, status: 'interrupted' as const } : task))
      this.paused.delete(runId); this.cancelled.delete(runId)
      this.emit(runId, 'queued', 'status', `从失败检查点继续：${plan.reason}复用 ${plan.steps.filter((step) => step.action === 'reuse').length} 步，待汇总 ${plan.steps.filter((step) => step.action === 'integrate').length} 步。原失败：${run.failure!.message}`)
      const updated = this.requireRun(runId)
      this.launch(runId, () => this.implement(updated))
      return updated
    } finally { this.recovering.delete(runId) }
  }

  cancel(runId: string): void {
    runOperations(this.database).assertRunAvailable(runId)
    if (this.active.has(runId)) this.cancelled.add(runId)
    this.paused.delete(runId)
    this.executors.cancel(runId)
    this.verification.cancel(runId)
    this.database.updateRun(runId, { status: 'cancelled' })
    this.emit(runId, 'cancelled', 'status', '任务已取消')
  }

  shutdown(): void {
    for (const runId of this.active) {
      const run = this.requireRun(runId)
      this.paused.add(runId)
      this.executors.cancel(runId)
      this.verification.cancel(runId)
      this.database.updateRun(runId, {
        checkpointPhase: run.status === 'queued' || run.status === 'paused' ? run.checkpointPhase ?? 'queued' : run.status, status: 'paused', pauseReason: 'interrupted', error: '应用退出，活动执行器已终止；可从检查点恢复。'
      })
    }
  }

  private async plan(run: RunSummary): Promise<void> {
    const settings = this.settingsForRun(run)
    await this.ensureConfiguredModels(run.id, settings, run.executionWorkspace ?? run.workspace, workflowRoles(run.workflow))
    let isolatedRun = run
    if (!run.executionWorkspace) {
        this.emit(run.id, 'queued', 'status', '正在创建隔离 Git worktree')
        const prepared = await this.workspaces.prepare(run)
        isolatedRun = { ...run, executionWorkspace: prepared.path, branch: prepared.branch, baseCommit: prepared.baseCommit, isolated: prepared.isolated }
        this.database.updateRun(run.id, { executionWorkspace: prepared.path, branch: prepared.branch, baseCommit: prepared.baseCommit, isolated: prepared.isolated })
        if (prepared.initializedRepository) this.emit(run.id, 'queued', 'status', '已为新项目建立本地 Git 基线；未导入任何已有文件。')
        this.emit(run.id, 'queued', 'status', `已创建隔离分支 ${prepared.branch}`)
        if (prepared.sourceDirty) this.emit(run.id, 'queued', 'stderr', '源工作目录存在未提交改动；隔离分支基于 HEAD，不包含这些改动。')
    }
    if (run.workflow === 'quick') {
      this.assertActive(run.id)
      const contract: ExecutionContract = { version: 1, summary: run.objective, assumptions: [], risks: [], steps: [{
        id: 'quick-task', title: run.title, description: run.objective, acceptanceCriteria: [run.objective], files: [], dependsOn: [], verificationCommands: [], status: 'approved'
      }] }
      this.database.updateRun(run.id, { contract, plan: JSON.stringify(contract, null, 2), status: 'queued', checkpointPhase: 'implementing' })
      this.emit(run.id, 'queued', 'status', '轻量流程：按任务目标直接实现，保留独立验证与审核')
      await this.implement(this.requireRun(run.id))
      return
    }
    const contract = await this.runStructuredRole('planner', isolatedRun, settings, this.plannerPrompt(isolatedRun))
    this.assertActive(run.id)
    const confidence = contract.confidence ?? 0.8
    if (run.workflow !== 'strict' && settings.approvals.planner.autoApprove && confidence >= settings.approvals.planner.minConfidence) {
      const approved = { ...contract, steps: contract.steps.map((step) => ({ ...step, status: 'approved' as const })) }
      this.database.updateRun(run.id, { contract: approved, plan: JSON.stringify(approved, null, 2), status: 'queued', checkpointPhase: 'implementing' })
      this.emit(run.id, 'queued', 'status', `规划置信度 ${formatConfidence(confidence)}，已按设置替你批准`)
      await this.implement(this.requireRun(run.id))
      return
    }
    this.database.updateRun(run.id, { contract, plan: JSON.stringify(contract, null, 2), status: 'awaiting_approval', checkpointPhase: 'planning' })
    this.emit(run.id, 'awaiting_approval', 'status', `结构化执行合同已生成，置信度 ${formatConfidence(confidence)}，等待批准`)
  }

  private async implement(run: RunSummary): Promise<void> {
    const settings = this.settingsForRun(run)
    const contract = run.contract!
    const resumePhase = run.checkpointPhase
    const canResumeEvidence = ['verifying', 'reviewing'].includes(resumePhase ?? '') && run.implementationReport
    let implementationReport = canResumeEvidence ? run.implementationReport! : await this.runImplementation(run, settings)
    if (canResumeEvidence) this.database.updateRun(run.id, { status: resumePhase === 'reviewing' ? 'reviewing' : 'verifying' })
      this.assertActive(run.id)
      await assertConversationScope(this.requireRun(run.id))
      this.database.updateRun(run.id, { implementationReport, result: JSON.stringify(implementationReport, null, 2) })

    let reviewDecision: ReviewDecision | undefined
    for (let attempt = run.reviewAttempt ?? 0; attempt <= settings.maxReviewLoops; attempt += 1) {
        await assertConversationScope(this.requireRun(run.id))
        this.database.updateRun(run.id, { reviewAttempt: attempt })
        let verification: VerificationReport
        if (resumePhase === 'reviewing' && attempt === (run.reviewAttempt ?? 0) && run.verification) {
          verification = run.verification
          this.emit(run.id, 'reviewing', 'status', '已从审核检查点恢复，复用此前独立验证证据')
        } else {
          this.database.invalidateRunEvidence(run.id, false)
          this.database.updateRun(run.id, { status: 'verifying', checkpointPhase: 'verifying' })
          this.emit(run.id, 'verifying', 'status', 'Foreman 正在独立执行验证门禁')
          const suggested = contract.steps.flatMap((step) => step.verificationCommands)
          const verificationStartedAt = new Date().toISOString(); const verificationStarted = Date.now()
          try {
          verification = await this.verification.verify(run.executionWorkspace ?? run.workspace, settings.verification, suggested, run.id)
          this.recordStageMetric(run.id, {
            stage: 'verifier', label: `独立验证 · 第 ${attempt + 1} 轮`, attempt: attempt + 1, status: verification.status === 'failed' ? 'failed' : 'completed',
            executor: 'foreman-local', startedAt: verificationStartedAt, completedAt: new Date().toISOString(), durationMs: Date.now() - verificationStarted,
            inputTokens: 0, outputTokens: 0, costUsd: 0, resourceDetail: `${verification.checks.length} 条本地命令 · ${verification.checks.filter((check) => check.passed).length} 通过`
          })
          } catch (error) {
          const problem = error instanceof Error ? error.message : String(error)
          this.recordStageMetric(run.id, {
            stage: 'verifier', label: `独立验证 · 第 ${attempt + 1} 轮`, attempt: attempt + 1, status: 'failed', executor: 'foreman-local',
            startedAt: verificationStartedAt, completedAt: new Date().toISOString(), durationMs: Date.now() - verificationStarted,
            inputTokens: 0, outputTokens: 0, costUsd: 0, resourceDetail: '本地验证异常终止', problem
          })
          throw error
          }
          this.database.updateRun(run.id, { verification })
          for (const item of verification.commandPlan?.excluded ?? []) this.emit(run.id, 'verifying', 'status', `未纳入验证：${item.command} — ${item.reason}`)
          for (const check of verification.checks) this.emit(run.id, 'verifying', check.passed ? 'result' : 'stderr', `${check.passed ? 'PASS' : 'FAIL'} ${check.command} (${check.durationMs}ms)`)
        }
        this.assertActive(run.id)
        if (verification.status === 'failed' && settings.verification.stopOnFailure) {
          throw new Error('独立验证未通过，已按“失败即停止”设置停止，尚未启动审核。验证报告与实现产出已保留，可检查失败命令后从验证检查点继续。')
        }
        const inspection = await this.workspaces.inspect(run)
        reviewDecision = await this.runStructuredRole('reviewer', run, settings, this.reviewerPrompt(run, contract, implementationReport, verification, attempt, inspection))
        this.assertActive(run.id)
        await assertConversationScope(this.requireRun(run.id))
        this.database.updateRun(run.id, { reviewDecision, review: JSON.stringify(reviewDecision, null, 2),
          reviewHistory: [...(this.requireRun(run.id).reviewHistory ?? []), { attempt, at: new Date().toISOString(), decision: reviewDecision }] })
        const blockers = reviewDeliveryBlockers(this.requireRun(run.id))
        const autoReview = run.workflow !== 'strict' && settings.approvals.reviewer.autoApprove && reviewDecision.confidence >= settings.approvals.reviewer.minConfidence
          && (reviewDecision.verdict !== 'approved' || verification.status === 'failed' || blockers.length === 0)
        if (!autoReview) {
          this.database.updateRun(run.id, { status: 'awaiting_review_approval', checkpointPhase: 'reviewing' })
          this.emit(run.id, 'awaiting_review_approval', 'status', reviewDecision.verdict === 'approved' && blockers.length
            ? `审核需要人工处理：${blockers.join(' ')}` : `审核模型自评 ${formatConfidence(reviewDecision.confidence)}，等待人工确认`)
          return
        }
        this.emit(run.id, 'reviewing', 'status', `审核模型自评 ${formatConfidence(reviewDecision.confidence)}，已按设置处理审核结论`)
        if (reviewDecision.verdict === 'approved' && verification.status !== 'failed') {
          this.complete(this.requireRun(run.id), 'automatic')
          return
        }
        if (attempt === settings.maxReviewLoops) throw new Error(`审核在 ${attempt + 1} 轮后仍未通过`)
        this.database.invalidateRunEvidence(run.id, true)
        this.database.updateRun(run.id, { reviewAttempt: attempt + 1, checkpointPhase: 'implementing',
          additionalInstructions: [this.requireRun(run.id).additionalInstructions, this.reworkPrompt(run, reviewDecision, verification)].filter(Boolean).join('\n\n') })
        implementationReport = await this.runStructuredRole('implementer', run, settings, this.reworkPrompt(run, reviewDecision, verification))
        this.database.updateRun(run.id, { implementationReport, result: JSON.stringify(implementationReport, null, 2), reviewAttempt: attempt + 1, checkpointPhase: 'verifying' })
    }
  }

  private async runImplementation(run: RunSummary, settings: AppSettings): Promise<ImplementationReport> {
    const parallel = run.executionPolicy?.maxParallelAgents ?? 1
    if (parallel <= 1 || (run.reviewAttempt ?? 0) > 0) return this.runStructuredRole('implementer', run, settings, this.implementerPrompt(run, run.contract!))
    this.assertActive(run.id)
    this.database.updateRun(run.id, { status: 'implementing', checkpointPhase: 'implementing' })
    return new ParallelRunner(this.database).execute(run, settings, () => this.assertActive(run.id), async (task, current) => {
      const step = current.contract!.steps.find((item) => item.id === task.stepId)!
      const prompt = `任务目标：${run.objective}\n你只负责步骤 ${task.stepId}：${JSON.stringify(step)}\n允许修改范围：${task.files.join('、') || '本隔离工作区'}\n其他 agent 正在独立工作，不要修改其他工作区、切换分支或操作共享服务。只使用本工作区的测试资源；需要共享数据库或端口时先报告阻塞。\n补充要求：${run.additionalInstructions || '无'}\n${task.attempt > 1 ? '这是接续执行：先检查保留的文件和过程记录，再完成剩余工作；外部操作结果不确定时先核实，不要盲目重复。\n' : ''}完成后返回真实改动、命令及未解决事项，Foreman 会汇总后独立验证。`
      return this.runStructuredRole('implementer', current, settings, prompt, task)
    }, () => this.executors.cancel(run.id))
  }

  private async runRole(role: RoleKey, run: RunSummary, settings: AppSettings, taskPrompt: string, agent?: AgentTask): Promise<string> {
    this.assertActive(run.id)
    this.assertGoalAllowsWork(run.id)
    const config = agent?.config ?? settings.roles[role]
    const workspace = agent?.workspace ?? run.executionWorkspace ?? run.workspace
    this.executors.assertCanExecute(run.id)
    await this.modelRuntime.ensure(config, workspace)
    this.assertActive(run.id)
    if (agent && this.requireRun(run.id).agentTasks?.some((task) => task.status === 'failed')) throw new Error('同任务 Agent 已失败，停止启动新进程')
    const phase: RunStatus = role === 'planner' ? 'planning' : role === 'reviewer' ? 'reviewing' : 'implementing'
    this.database.updateRun(run.id, { status: phase, checkpointPhase: phase })
    this.emit(run.id, phase, 'status', `${roleLabel(role)} · ${config.executor} / ${config.model} / ${config.effort}`)
    const packet = await this.memory.prepare({ workspace: run.workspace, objective: run.objective, role, headCommit: agent?.baseCommit, executionWorkspace: workspace }, settings)
    for (const warning of packet.warnings ?? []) this.emit(run.id, phase, 'status', warning)
    if (packet.entries.length) this.emit(run.id, phase, 'status', `已为${roleLabel(role)}召回 ${packet.entries.length} 条已批准记忆`)
    const working = agent ? (this.requireRun(run.id).agentTasks ?? []).filter((task) => task.id === agent.id || (agent.dependencies.includes(task.stepId) && task.status === 'integrated'))
      .map((task) => ({ agentId: task.id, stepId: task.stepId, status: task.status, commit: task.commit, report: task.report, error: task.error })) : []
    const contextText = packet.text + (working.length ? `\n<task_working_memory>以下仅是本任务的过程记录，不是项目已验证事实：${JSON.stringify(working).slice(0, 12000)}</task_working_memory>` : '')
    if (agent) this.database.updateRun(run.id, { agentTasks: this.requireRun(run.id).agentTasks!.map((task) => task.id === agent.id ? { ...task,
      memorySnapshot: { id: randomUUID(), at: new Date().toISOString(), headCommit: agent.baseCommit, entries: packet.entries.map((entry) => ({ id: entry.id, version: entry.version, updatedAt: entry.updatedAt, sourceCommit: entry.sourceCommit })), text: contextText } } : task) })
    this.assertActive(run.id)
    if (agent && this.requireRun(run.id).agentTasks?.some((task) => task.status === 'failed')) throw new Error('同任务 Agent 已失败，停止启动新进程')
    const executor = this.executors.get(config.executor)
    this.assertGoalAllowsWork(run.id)
    const skillPrompt = config.skillMode === 'explicit' && config.skills.length
      ? `\n\n本角色必须使用以下已配置 Skill：${config.skills.join('、')}。先读取并遵循它们的完整说明；若某项不可用，请明确报告，不要静默替代。`
      : ''
    if (config.skillMode === 'explicit' && config.skills.length) this.emit(run.id, phase, 'status', `已为${roleLabel(role)}指定 ${config.skills.length} 个 Skill`)
    const verificationContext = role === 'implementer'
      ? `\n\nForeman 将独立执行的验证计划（来自应用设置和合同，不要求仓库内另存配置）：\n${JSON.stringify(await resolveVerificationCommands(workspace, settings.verification, run.contract?.steps.flatMap(step => step.verificationCommands)), null, 2)}\n这里是待运行计划，不是通过证据。实现报告只记录你实际执行过的命令与真实阻塞；不要因合同命令为空而判断应用未配置验证。`
      : ''
    this.assertActive(run.id)
    const startedAt = new Date().toISOString(); const started = Date.now()
    try {
      const result = await executor.execute({
        executionId: agent ? `${agent.id}:${randomUUID()}` : undefined, runId: run.id, role, model: config.model, effort: config.effort,
        workspace, prompt: `${config.prompt}${skillPrompt}${contextText}\n\n${taskPrompt}${verificationContext}`,
        emit: (event) => this.persistAndSink({ ...event, message: agent ? `[agent:${agent.stepId}:${agent.id}] ${event.message}` : event.message, at: new Date().toISOString() })
      })
      const usage = result.usage ?? { inputTokens: 0, outputTokens: 0, costUsd: 0 }
      if (result.usage) {
        const current=this.database.getRun(run.id)?.run
        this.database.updateRun(run.id,{ usageTokens:(current?.usageTokens??0)+usage.inputTokens+usage.outputTokens,costUsd:(current?.costUsd??0)+(usage.costUsd??0) })
      }
      this.recordStageMetric(run.id, {
        stage: role, agentTaskId: agent?.id, agentStepId: agent?.stepId, label: `${agent ? `Agent ${agent.stepId}` : roleLabel(role)} · 第 ${agent?.attempt ?? (this.database.getRun(run.id)?.run.reviewAttempt ?? 0) + 1} 次`,
        attempt: agent?.attempt ?? (this.database.getRun(run.id)?.run.reviewAttempt ?? 0) + 1, status: 'completed', executor: config.executor, model: config.model,
        startedAt, completedAt: new Date().toISOString(), durationMs: Date.now() - started, inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens, costUsd: usage.costUsd ?? 0, resourceDetail: `${config.effort} · ${packet.entries.length} 条记忆 · ${config.skills.length} 个指定 Skill`
      })
      return result.output
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error)
      this.recordStageMetric(run.id, {
        stage: role, agentTaskId: agent?.id, agentStepId: agent?.stepId, label: `${agent ? `Agent ${agent.stepId}` : roleLabel(role)} · 第 ${agent?.attempt ?? (this.database.getRun(run.id)?.run.reviewAttempt ?? 0) + 1} 次`,
        attempt: agent?.attempt ?? (this.database.getRun(run.id)?.run.reviewAttempt ?? 0) + 1, status: 'failed', executor: config.executor, model: config.model,
        startedAt, completedAt: new Date().toISOString(), durationMs: Date.now() - started, inputTokens: 0, outputTokens: 0, costUsd: 0, resourceDetail: `${config.effort} · 执行异常终止`, problem
      })
      throw error
    }
  }

  private recordStageMetric(runId: string, metric: Omit<RunStageMetric, 'id'>): void {
    this.database.addStageMetric(runId, { id: randomUUID(), ...metric })
  }

  private async runStructuredRole<R extends RoleKey>(role: R, run: RunSummary, settings: AppSettings, taskPrompt: string, agent?: AgentTask): Promise<R extends 'planner' ? ExecutionContract : R extends 'implementer' ? ImplementationReport : ReviewDecision> {
    const first = await this.runRole(role, run, settings, `${taskPrompt}${this.protocol.instructions(role)}`, agent)
    this.assertActive(run.id)
    try { return this.protocol.decode(role, first) as never }
    catch (error) {
      this.assertActive(run.id)
      this.emit(run.id, role === 'planner' ? 'planning' : role === 'reviewer' ? 'reviewing' : 'implementing', 'stderr', '模型输出协议无效，正在请求一次格式修复')
      const repaired = await this.runRole(role, run, settings, this.protocol.repairPrompt(role, first, error), agent)
      this.assertActive(run.id)
      return this.protocol.decode(role, repaired) as never
    }
  }

  private emit(runId: string, phase: RunStatus, kind: RunEvent['kind'], message: string): void {
    this.persistAndSink({ runId, phase, kind, message, at: new Date().toISOString() })
  }

  private persistAndSink(event: RunEvent): void {
    this.sink(this.database.addEvent(event))
  }

  private assertActive(runId: string): void {
    const status = this.database.getRun(runId)?.run.status
    if (this.paused.has(runId) || status === 'paused') throw new Error('任务已暂停')
    if (this.cancelled.has(runId) || status === 'cancelled') throw new Error('任务已取消')
  }

  private launch(runId: string, task: () => Promise<void>): void {
    if (this.active.has(runId)) throw new Error('任务已经在运行，请勿重复启动')
    const release = runOperations(this.database).beginExecution(runId)
    this.active.add(runId)
    void task()
      .catch((error) => this.fail(runId, error))
      .finally(() => {
        this.active.delete(runId)
        this.cancelled.delete(runId)
        release()
      })
  }

  private requireRun(runId: string): RunSummary {
    const run = this.database.getRun(runId)?.run
    if (!run) throw new Error('任务不存在')
    return run
  }

  private complete(run: RunSummary, mode: 'manual' | 'automatic', acceptSkippedVerification = false): RunSummary {
    if (!run.contract) throw new Error('任务缺少执行合同')
    const blockers = reviewDeliveryBlockers(run, mode === 'manual' && acceptSkippedVerification)
    if (blockers.length) throw new Error(blockers.join(' '))
    const completedContract = { ...run.contract, steps: run.contract.steps.map((step) => ({ ...step, status: 'completed' as const })) }
    this.database.updateRun(run.id, { status: 'completed', contract: completedContract, checkpointPhase: 'reviewing', error: '',
      reviewApproval: { mode, at: new Date().toISOString(), acceptedSkippedVerification: run.verification?.status === 'skipped' && acceptSkippedVerification } })
    this.emit(run.id, 'completed', 'result', '任务已通过审核')
    return this.requireRun(run.id)
  }

  private startRework(run: RunSummary, feedback: string): RunSummary {
    this.assertGoalAllowsWork(run.id)
    const settings = this.database.getSettings()
    const nextAttempt = (run.reviewAttempt ?? 0) + 1
    if (nextAttempt > settings.maxReviewLoops) throw new Error(`已达到最大返工轮次 ${settings.maxReviewLoops}`)
    const instructions = [run.additionalInstructions, `人工审核补充意见：${feedback}`].filter(Boolean).join('\n\n')
    this.database.updateRun(run.id, { status: 'queued', checkpointPhase: 'implementing', reviewAttempt: nextAttempt,
      additionalInstructions: instructions, error: '' })
    const updated = this.requireRun(run.id)
    this.emit(run.id, 'queued', 'status', `审核意见已确认，准备进行第 ${nextAttempt + 1} 轮实现`)
    this.launch(run.id, () => this.implement(updated))
    return updated
  }

  private async fail(runId: string, error: unknown): Promise<void> {
    const status = this.database.getRun(runId)?.run.status
    if (this.cancelled.has(runId) || this.paused.has(runId) || status === 'paused' || status === 'cancelled') return
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof ConversationBudgetError || error instanceof ConversationCapacityError) {
      const run = this.requireRun(runId)
      this.database.updateRun(runId, { status: 'paused', checkpointPhase: run.checkpointPhase ?? (status === 'queued' ? 'planning' : status), pauseReason: error instanceof ConversationCapacityError ? 'capacity' : 'budget', error: message })
      this.emit(runId, 'paused', 'status', message)
      return
    }
    if (error instanceof ModelPreflightError) {
      this.database.updateRun(runId, { status: 'paused', checkpointPhase: status, pauseReason: 'preflight', error: message })
      this.emit(runId, 'paused', 'error', `${message}。任务尚未进入正式模型调用；修改模型、推理强度或 API 配置后可恢复。`)
      return
    }
    if (isAuthorizationError(message)) {
      this.database.updateRun(runId, { status: 'paused', checkpointPhase: status, pauseReason: 'authorization',
        error: `执行器尚未授权或登录已失效：${message}` })
      this.emit(runId, 'paused', 'error', '任务已安全暂停。完成对应 CLI 登录后，可从当前检查点恢复。')
      return
    }
    const failure = await this.recovery.capture(this.requireRun(runId), message)
    if (this.paused.has(runId) || this.cancelled.has(runId) || ['paused', 'cancelled'].includes(this.requireRun(runId).status)) return
    this.database.updateRun(runId, { status: 'failed', checkpointPhase: failure.phase, failure, error: message })
    this.emit(runId, 'failed', 'error', message)
  }

  private plannerPrompt(run: RunSummary) {
    return `任务标题：${run.title}\n任务目标：${run.objective}\n隔离工作目录：${run.executionWorkspace ?? run.workspace}\n分支：${run.branch ?? '未创建'}\n补充意见：${run.additionalInstructions || '无'}\n${run.fileScope ? `本任务只能修改这些文件或目录范围：${JSON.stringify(run.fileScope)}。超出范围应报告阻塞，不得自行扩展。\n` : ''}请先检查仓库现状，再制定计划。每步声明明确的仓库内文件或目录 files，以及依赖步骤 ID dependsOn；独立步骤用 []，有前后依赖必须列出，不能为追求并行省略逻辑或共享资源依赖。`
  }

  private async ensureConfiguredModels(runId: string, settings: AppSettings, workspace: string, roles: RoleKey[]): Promise<void> {
    this.executors.assertCanExecute(runId)
    this.assertGoalAllowsWork(runId)
    const unique = [...new Map(roles.map((role) => {
      const config = settings.roles[role]
      return [`${config.executor}\0${config.model}\0${config.effort}`, { role, config }] as const
    })).values()]
    this.emit(runId, 'queued', 'status', `正在预检 ${unique.length} 组执行器、模型、推理强度与远端 API`)
    for (const item of unique) {
      this.executors.assertCanExecute(runId)
      const status = await this.modelRuntime.ensure(item.config, workspace)
      this.emit(runId, 'queued', 'status', `${roleLabel(item.role)}预检通过 · ${status.kind} / ${status.model} / ${status.effort}${status.cached ? '（缓存）' : ''}`)
    }
  }

  private settingsForRun(run: RunSummary): AppSettings {
    const settings = this.database.getSettings()
    return run.executionModels ? { ...settings, roles: run.executionModels, execution: run.executionPolicy ?? settings.execution } : settings
  }

  private assertGoalAllowsWork(runId: string, requiresExecution = true): void {
    if (requiresExecution) this.executors.assertCanExecute(runId)
    const detail = this.database.getGoalForRun(runId)
    if (!detail) return
    if (detail.tasks.find(task => task.id === detail.goal.currentTaskId)?.runId !== runId) throw new Error('此任务已不是长期目标的当前任务，请在目标页面处理。')
    const reason = goalBudgetExceeded(detail.goal)
    if (reason) {
      this.database.updateGoal(detail.goal.id, { status: 'failed', terminalReason: reason })
      throw new Error(reason)
    }
    if (!['active', 'waiting_approval'].includes(detail.goal.status)) throw new Error('长期目标当前不可执行，请先在目标页面恢复或重新规划。')
  }

  private implementerPrompt(run: RunSummary, contract: ExecutionContract) {
    return `任务目标：${run.objective}\n\n已批准的执行合同：\n${JSON.stringify(contract, null, 2)}\n\n补充指令：${run.additionalInstructions || '无'}\n${run.fileScope ? `只能修改声明文件或目录：${JSON.stringify(run.fileScope)}。其他任务可能同时工作，不得更改范围外文件或共享资源；有依赖时报告阻塞。\n` : ''}${run.failure ? '这是失败后的接续执行：先检查保留的文件和过程记录，再完成剩余工作；外部操作结果不确定时先核实，不要盲目重复。\n' : ''}现在执行合同。不要把自述当作验证证据，Foreman 会独立运行门禁。`
  }

  private reviewerPrompt(run: RunSummary, contract: ExecutionContract, result: ImplementationReport, verification: import('../shared/contracts').VerificationReport, attempt: number, inspection: { stat: string; filesChanged: number; additions: number; deletions: number }) {
    return `任务目标：${run.objective}\n\n当前补充要求与返工记录：\n${run.additionalInstructions || '无'}\n\n执行合同：\n${JSON.stringify(contract)}\n\n执行器报告：\n${JSON.stringify(result)}\n\nForeman 独立验证报告：\n${JSON.stringify(verification)}\n\n变更概况：${inspection.filesChanged} 个文件，+${inspection.additions} / -${inspection.deletions}\n${inspection.stat}\n\n这是第 ${attempt + 1} 轮审核。独立检查仓库与 git diff，同时核对用户补充要求。验证 status=failed 时不得批准；status=skipped 时必须明确评估缺少自动门禁的风险。`
  }

  private reworkPrompt(run: RunSummary, review: ReviewDecision, verification: import('../shared/contracts').VerificationReport) {
    return `任务目标：${run.objective}\n\n结构化审核意见：\n${JSON.stringify(review, null, 2)}\n\n失败门禁：\n${JSON.stringify(verification.checks.filter((check) => !check.passed), null, 2)}\n\n只处理审核或门禁指出的问题。`
  }
}

function roleLabel(role: RoleKey): string {
  return role === 'planner' ? '规划' : role === 'reviewer' ? '审核' : '执行'
}

function formatConfidence(value: number): string { return `${Math.round(value * 100)}%` }

function appendInstructions(existing: string | undefined, supplement: string | undefined): string | undefined {
  return [existing, supplement?.trim()].filter(Boolean).join('\n\n') || undefined
}

function isAuthorizationError(message: string): boolean {
  return /unauthori[sz]ed|not logged in|login required|authentication (?:failed|required)|invalid (?:api[_ -]?key|token)|oauth|请.*登录|未登录|授权.*失效|authentication_error/i.test(message)
}
