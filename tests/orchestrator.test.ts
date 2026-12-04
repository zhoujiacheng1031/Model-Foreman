import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentExecutor, ExecuteRequest, ExecuteResult } from '../src/main/executors/types'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { Orchestrator } from '../src/main/orchestrator'
import { ForemanDatabase } from '../src/main/storage/database'
import type { WorkspaceManager } from '../src/main/workspace/types'
import { LocalVerificationModule } from '../src/main/verification/local-verification'

class FakeExecutor implements AgentExecutor {
  readonly kind = 'codex' as const
  readonly calls: ExecuteRequest[] = []

  async probe() { return { installed: true, executable: 'fake', version: 'test' } }
  cancel() {}
  async execute(request: ExecuteRequest): Promise<ExecuteResult> {
    this.calls.push(request)
    const output = request.role === 'planner' ? JSON.stringify({ version: 1, summary: '实现功能', assumptions: [], risks: [], steps: [
      { id: 'step-1', title: '实现功能', description: '完成目标', acceptanceCriteria: ['测试通过'], files: [], verificationCommands: [], status: 'pending' }
    ] }) : request.role === 'reviewer' ? JSON.stringify({ verdict: 'approved', summary: '符合目标', findings: [], confidence: .95 })
      : JSON.stringify({ summary: '实现完成，测试通过', filesChanged: [], commandsRun: [], unresolved: [] })
    return { output, exitCode: 0, usage: { inputTokens: 120, outputTokens: 35, costUsd: .01 } }
  }
}

class FakeWorkspace implements WorkspaceManager {
  async prepare() {
    return { path: '/tmp/foreman-isolated', branch: 'foreman/test-12345678', baseCommit: 'abc123', isolated: true, sourceDirty: false, initializedRepository: false }
  }
  async inspect() { return { diff: '', stat: '', filesChanged: 0, additions: 0, deletions: 0 } }
  async merge() { return { commit: 'abc123' } }
  async discard() { return {} }
}

class BlockingExecutor implements AgentExecutor {
  readonly kind = 'codex' as const
  calls: ExecuteRequest[] = []
  cancelled = false
  async probe() { return { installed: true, executable: 'fake', version: 'test' } }
  execute(request: ExecuteRequest): Promise<{ output: string; exitCode: number }> {
    this.calls.push(request)
    return new Promise(() => {})
  }
  cancel() { this.cancelled = true }
}

class CancelRaceExecutor implements AgentExecutor {
  readonly kind = 'codex' as const
  calls = 0
  private release?: () => void
  async probe() { return { installed:true, executable:'fake', version:'test' } }
  execute(): Promise<{ output:string; exitCode:number }> {
    this.calls += 1
    return new Promise((resolve) => { this.release = () => resolve({ output:'invalid protocol output', exitCode:0 }) })
  }
  cancel() { this.release?.() }
}

class RecoverableExecutor extends FakeExecutor {
  private reject?: (error: Error) => void
  private block = true
  override execute(request: ExecuteRequest): Promise<{ output: string; exitCode: number }> {
    this.calls.push(request)
    if (this.block) {
      this.block = false
      return new Promise((_resolve, reject) => { this.reject = reject })
    }
    const output = JSON.stringify({ version: 1, summary: '恢复后的合同', assumptions: [], risks: [], steps: [
      { id: 's1', title: '恢复', description: '继续执行', acceptanceCriteria: ['完成'], files: [], verificationCommands: [], status: 'pending' }
    ] })
    return Promise.resolve({ output, exitCode: 0 })
  }
  override cancel() { this.reject?.(new Error('cancelled')); this.reject = undefined }
}

class RepairingExecutor extends FakeExecutor {
  private plannerAttempts = 0
  override async execute(request: ExecuteRequest) {
    if (request.role === 'planner' && this.plannerAttempts++ === 0) { this.calls.push(request); return { output: 'not-json', exitCode: 0 } }
    return super.execute(request)
  }
}

class UnauthorizedExecutor extends FakeExecutor {
  override async execute(request: ExecuteRequest): Promise<ExecuteResult> {
    this.calls.push(request)
    throw new Error('Authentication required: not logged in')
  }
}

describe('Orchestrator', () => {
  // FakeWorkspace has no on-disk project. Successful orchestration fixtures need explicit verification evidence.
  beforeEach(() => { vi.spyOn(LocalVerificationModule.prototype, 'verify').mockResolvedValue({ origin: 'foreman-local-verifier', status: 'passed', passed: true,
    commit: 'fixture', workspaceFingerprint: 'fixture', startedAt: '', completedAt: '', checks: [{ command: 'fixture-check', exitCode: 0, passed: true, durationMs: 1, output: 'ok' }] }) })
  afterEach(() => vi.restoreAllMocks())

  it('切换协作组合不改变等待审批任务后续执行和审核的角色配置', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new FakeExecutor()
    const original = database.getSettings()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '固定角色组合', objective: '批准后使用原组合继续', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    const next = database.getSettings()
    for (const config of Object.values(next.roles)) { config.model = 'different-model'; config.prompt = '新的组合提示词' }
    database.saveSettings(next)
    await orchestrator.command(run.id, { type: 'approve_plan', contract: database.getRun(run.id)!.run.contract! })
    await waitFor(() => database.getRun(run.id)?.run.status === 'completed')
    expect(database.getRun(run.id)?.run.executionModels).toEqual(original.roles)
    expect(executor.calls.map(call => call.model)).toEqual(['planner', 'implementer', 'reviewer'].map(role => original.roles[role as keyof typeof original.roles].model))
    expect(executor.calls.every(call => !call.prompt.includes('新的组合提示词'))).toBe(true)
  })

  it.each(['awaiting_approval', 'awaiting_review_approval'] as const)('暂停 %s 后直接恢复仍停留在原批准点，不重新调用模型', async phase => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new FakeExecutor()
    const settings = database.getSettings()
    database.saveSettings({ ...settings, approvals: { ...settings.approvals, reviewer: { ...settings.approvals.reviewer, autoApprove: false } } })
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '暂停批准点', objective: '批准后才能继续', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    if (phase === 'awaiting_review_approval') {
      await orchestrator.command(run.id, { type: 'approve_plan', contract: database.getRun(run.id)!.run.contract! })
      await waitFor(() => database.getRun(run.id)?.run.status === phase)
    }
    const before = database.getRun(run.id)!.run
    const calls = executor.calls.length
    await orchestrator.pause(run.id)
    expect(database.getRun(run.id)?.run).toMatchObject({ status: 'paused', checkpointPhase: phase })
    const resumed = orchestrator.resume(run.id)
    expect(resumed.status).toBe(phase)
    expect(resumed.contract).toEqual(before.contract)
    expect(resumed.reviewDecision).toEqual(before.reviewDecision)
    expect(executor.calls).toHaveLength(calls)
  })

  it('在待批准计划中补充要求时重新规划，保留人工批准门禁', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd()); const executor = new FakeExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '修改计划', objective: '等待新要求', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    await orchestrator.pause(run.id)
    orchestrator.resume(run.id, '新增要求：保留公开接口')
    await waitFor(() => executor.calls.length === 2 && database.getRun(run.id)?.run.status === 'awaiting_approval')
    expect(executor.calls.map(call => call.role)).toEqual(['planner', 'planner'])
    expect(executor.calls[1].prompt).toContain('保留公开接口')
  })

  it('在待审核确认点补充要求会重新实现、验证与审核，保留旧审核历史', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd()); const executor = new FakeExecutor()
    const settings = database.getSettings()
    database.saveSettings({ ...settings, approvals: { ...settings.approvals, reviewer: { ...settings.approvals.reviewer, autoApprove: false } } })
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '审核补充', objective: '重新验收新要求', workspace: process.cwd(), workflow: 'quick' })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_review_approval')
    await orchestrator.pause(run.id)
    orchestrator.resume(run.id, '新增约束：覆盖注销场景')
    await waitFor(() => executor.calls.length === 4 && database.getRun(run.id)?.run.status === 'awaiting_review_approval')
    expect(executor.calls.map(call => call.role)).toEqual(['implementer', 'reviewer', 'implementer', 'reviewer'])
    expect(executor.calls.slice(2).every(call => call.prompt.includes('覆盖注销场景'))).toBe(true)
    expect(database.getRun(run.id)?.run.reviewHistory).toHaveLength(2)
    expect(LocalVerificationModule.prototype.verify).toHaveBeenCalledTimes(2)
  })

  it.each(['verifying', 'reviewing'] as const)('在 %s 检查点补充要求后重新实现与验证，并向审核传递新要求', async phase => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new FakeExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = database.createRun({ title: '更新要求', objective: '修复功能', workspace: process.cwd() })
    database.updateRun(run.id, { status: 'paused', checkpointPhase: phase, additionalInstructions: '保留原有约束',
      executionPolicy: { maxParallelAgents: 2, agents: [database.getSettings().roles.implementer] },
      executionWorkspace: '/tmp/foreman-isolated', contract: { version: 1, summary: '实现', assumptions: [], risks: [], steps: [
        { id: 's', title: '实现', description: '完成目标', acceptanceCriteria: ['通过'], files: [], verificationCommands: [], status: 'approved' }
      ] }, implementationReport: { summary: '旧实现', filesChanged: [], commandsRun: [], unresolved: [] },
      verification: { origin: 'foreman-local-verifier', status: 'passed', passed: true, commit: 'old', workspaceFingerprint: 'old', startedAt: '', completedAt: '', checks: [{ command: 'old-check', exitCode: 0, passed: true, durationMs: 1, output: 'ok' }] } })
    orchestrator.resume(run.id, '新增要求：不要修改公开接口')
    await waitFor(() => database.getRun(run.id)?.run.status === 'completed')
    expect(executor.calls.map(call => call.role)).toEqual(['implementer', 'reviewer'])
    expect(executor.calls.every(call => call.prompt.includes('不要修改公开接口') && call.prompt.includes('保留原有约束'))).toBe(true)
    expect(database.getRun(run.id)?.run.executionPolicy?.maxParallelAgents).toBe(1)
    expect(database.getRun(run.id)?.run.verification?.commit).toBe('fixture')
  })

  it('批准计划时补充意见追加到已有约束，不覆盖原指令', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new FakeExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '追加意见', objective: '实现功能', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    database.updateRun(run.id, { additionalInstructions: '保留兼容接口' })
    await orchestrator.command(run.id, { type: 'approve_plan', contract: database.getRun(run.id)!.run.contract!, feedback: '补充回归测试' })
    await waitFor(() => database.getRun(run.id)?.run.status === 'completed')
    expect(executor.calls.find(call => call.role === 'implementer')?.prompt).toContain('保留兼容接口')
    expect(executor.calls.find(call => call.role === 'reviewer')?.prompt).toContain('补充回归测试')
  })

  it('待交付任务可以重新验证与审核，但已交付任务不能再次启动', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new FakeExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '重新验收', objective: '更新文件快照', workspace: process.cwd(), workflow: 'quick' })
    await waitFor(() => database.getRun(run.id)?.run.status === 'completed')
    const implementerCalls = executor.calls.filter(call => call.role === 'implementer').length
    await orchestrator.command(run.id, { type: 'reverify' })
    await waitFor(() => database.getRun(run.id)?.run.status === 'completed')
    expect(executor.calls.filter(call => call.role === 'implementer')).toHaveLength(implementerCalls)
    expect(database.getRun(run.id)?.run.reviewHistory).toHaveLength(2)
    database.updateRun(run.id, { resolution: 'merged' })
    await expect(orchestrator.command(run.id, { type: 'reverify' })).rejects.toThrow('待交付任务')
  })

  it('高置信度审核不能自动放行跳过的验证，必须明确确认后才可交付', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new FakeExecutor()
    const skipped = { cancel() {}, verify: async () => ({ origin: 'foreman-local-verifier' as const, status: 'skipped' as const,
      passed: false, commit: 'fixture', workspaceFingerprint: 'fixture', startedAt: '', completedAt: '', checks: [] }) }
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {}, undefined, undefined, skipped)
    const run = orchestrator.start({ title: '缺少验证', objective: '审核通过仍需要真实验证', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    await orchestrator.command(run.id, { type: 'approve_plan', contract: database.getRun(run.id)!.run.contract! })
    await waitFor(() => ['completed', 'awaiting_review_approval'].includes(database.getRun(run.id)!.run.status))
    expect(database.getRun(run.id)?.run.status).toBe('awaiting_review_approval')
    await expect(orchestrator.command(run.id, { type: 'approve_review' })).rejects.toThrow('确认')
    await orchestrator.command(run.id, { type: 'approve_review', acceptSkippedVerification: true })
    expect(database.getRun(run.id)?.run).toMatchObject({ status: 'completed', reviewApproval: { mode: 'manual', acceptedSkippedVerification: true } })
  })

  it('轻量任务省去规划调用，同时保留实现、独立验证与审核', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new FakeExecutor()
    const verification = { cancel() {}, verify: async () => ({ origin: 'foreman-local-verifier' as const, status: 'passed' as const,
      passed: true, commit: 'fixture', workspaceFingerprint: 'fixture', startedAt: '', completedAt: '',
      checks: [{ command: 'check', exitCode: 0, passed: true, durationMs: 1, output: 'ok' }] }) }
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {}, undefined, undefined, verification)
    const run = orchestrator.start({ title: '轻量修复', objective: '修复明确的小问题', workspace: process.cwd(), workflow: 'quick' })
    await waitFor(() => ['completed', 'awaiting_approval'].includes(database.getRun(run.id)!.run.status))
    expect(database.getRun(run.id)?.run.status).toBe('completed')
    expect(executor.calls.map(call => call.role)).toEqual(['implementer', 'reviewer'])
    expect(database.getRun(run.id)?.run.stageMetrics?.map(metric => metric.stage)).toEqual(['implementer', 'verifier', 'reviewer'])
  })

  it('严格流程覆盖自动批准设置，并禁止确认跳过验证', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const settings = database.getSettings()
    settings.approvals.planner = { autoApprove: true, minConfidence: 0 }
    settings.approvals.reviewer = { autoApprove: true, minConfidence: 0 }
    database.saveSettings(settings)
    vi.mocked(LocalVerificationModule.prototype.verify).mockResolvedValue({ origin: 'foreman-local-verifier', status: 'skipped', passed: false,
      commit: 'fixture', workspaceFingerprint: 'fixture', startedAt: '', completedAt: '', checks: [] })
    const executor = new FakeExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '严格任务', objective: '必须真实验证', workspace: process.cwd(), workflow: 'strict' })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    expect(executor.calls.map(call => call.role)).toEqual(['planner'])
    await orchestrator.command(run.id, { type: 'approve_plan', contract: database.getRun(run.id)!.run.contract! })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_review_approval')
    await expect(orchestrator.command(run.id, { type: 'approve_review', acceptSkippedVerification: true })).rejects.toThrow('严格流程')
    vi.mocked(LocalVerificationModule.prototype.verify).mockResolvedValue({ origin: 'foreman-local-verifier', status: 'passed', passed: true,
      commit: 'fixture', workspaceFingerprint: 'fixture', startedAt: '', completedAt: 'reverified', checks: [{ command: 'check', exitCode: 0, passed: true, durationMs: 1, output: 'ok' }] })
    await orchestrator.command(run.id, { type: 'reverify' })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_review_approval')
    expect(executor.calls.map(call => call.role)).toEqual(['planner', 'implementer', 'reviewer', 'reviewer'])
    expect(database.getRun(run.id)?.run.reviewHistory).toHaveLength(2)
    await orchestrator.command(run.id, { type: 'approve_review' })
    expect(database.getRun(run.id)?.run.reviewApproval).toMatchObject({ mode: 'manual', acceptedSkippedVerification: false })
  })

  it('实现未解决事项与审核主要问题不能被高置信度批准覆盖', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new FakeExecutor()
    const execute = executor.execute.bind(executor)
    vi.spyOn(executor, 'execute').mockImplementation(async request => {
      const result = await execute(request)
      if (request.role === 'implementer') result.output = JSON.stringify({ summary: '尚有阻塞', filesChanged: [], commandsRun: [], unresolved: ['迁移尚未完成'] })
      if (request.role === 'reviewer') result.output = JSON.stringify({ verdict: 'approved', summary: '通过', confidence: 1,
        findings: [{ severity: 'major', title: '迁移遗漏', evidence: '缺少迁移', requiredChange: '补全迁移' }] })
      return result
    })
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '未完成实现', objective: '保留真实阻塞', workspace: process.cwd(), workflow: 'quick' })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_review_approval')
    await expect(orchestrator.command(run.id, { type: 'approve_review' })).rejects.toThrow('未解决事项')
    expect(database.getRun(run.id)?.run.status).toBe('awaiting_review_approval')
  })

  it.each([true, false])('验证失败时遵守严格模式 stopOnFailure=%s，并保留失败证据', async (strict) => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const settings = database.getSettings()
    settings.verification.stopOnFailure = strict
    settings.approvals.reviewer.autoApprove = false
    database.saveSettings(settings)
    const executor = new FakeExecutor()
    const verification = {
      cancel() {},
      verify: async () => ({ origin: 'foreman-local-verifier' as const, status: 'failed' as const, passed: false,
        commit: 'fixture', workspaceFingerprint: 'fixture', startedAt: '', completedAt: '',
        checks: [{ command: 'npm test', exitCode: 2, passed: false, durationMs: 1, output: 'test failed' }] })
    }
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {}, undefined, undefined, verification)
    const run = orchestrator.start({ title: '严格验证', objective: '失败后停止', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    await orchestrator.command(run.id, { type: 'approve_plan', contract: database.getRun(run.id)!.run.contract! })
    await waitFor(() => ['failed', 'awaiting_review_approval'].includes(database.getRun(run.id)!.run.status))
    const current = database.getRun(run.id)!.run
    expect(current.status).toBe(strict ? 'failed' : 'awaiting_review_approval')
    expect(executor.calls.filter(call => call.role === 'reviewer')).toHaveLength(strict ? 0 : 1)
    expect(current.verification).toMatchObject({ status: 'failed', checks: [{ command: 'npm test', exitCode: 2 }] })
    if (strict) {
      expect(current.checkpointPhase).toBe('verifying')
      expect(current.failure?.phase).toBe('verifying')
      expect(current.implementationReport).toBeDefined()
    } else {
      const calls = executor.calls.length
      await expect(orchestrator.command(run.id, { type: 'approve_review', acceptSkippedVerification: true })).rejects.toThrow('独立验证')
      expect(executor.calls).toHaveLength(calls)
      expect(database.getRun(run.id)?.run.status).toBe('awaiting_review_approval')
    }
  })

  it('按规划、执行、审核的顺序完成任务', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new FakeExecutor()
    const events: string[] = []
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), (event) => events.push(event.message))

    const run = orchestrator.start({ title: '测试任务', objective: '实现一个功能', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')

    expect(executor.calls.map((call) => call.role)).toEqual(['planner'])
    expect(database.getRun(run.id)?.run.branch).toBe('foreman/test-12345678')
    expect(database.getRun(run.id)?.run.baseCommit).toBe('abc123')
    const waiting = database.getRun(run.id)!.run
    orchestrator.updateContract(run.id, { ...waiting.contract!, steps: waiting.contract!.steps.map((step) => ({ ...step, status: 'approved' })) })
    orchestrator.approve(run.id)
    await waitFor(() => database.getRun(run.id)?.run.status === 'completed')

    const detail = database.getRun(run.id)
    expect(executor.calls.map((call) => call.role)).toEqual(['planner', 'implementer', 'reviewer'])
    expect(executor.calls.every((call) => call.workspace === '/tmp/foreman-isolated')).toBe(true)
    expect(detail?.run.contract?.summary).toContain('实现功能')
    expect(detail?.run.reviewDecision?.verdict).toBe('approved')
    expect(detail?.run.stageMetrics?.map((metric) => metric.stage)).toEqual(['planner', 'implementer', 'verifier', 'reviewer'])
    expect(detail?.run.stageMetrics?.filter((metric) => metric.stage !== 'verifier').every((metric) => metric.inputTokens === 120 && metric.outputTokens === 35)).toBe(true)
    expect(detail?.run.stageMetrics?.find((metric) => metric.stage === 'verifier')?.resourceDetail).toContain('本地命令')
    expect(detail?.run.usageTokens).toBe(465)
    expect(events).toContain('任务已通过审核')
  })

  it('应用退出时终止活动执行器并保留可恢复检查点', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new BlockingExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '长任务', objective: '持续执行', workspace: process.cwd() })
    await waitFor(() => executor.calls.length === 1)

    orchestrator.shutdown()

    expect(executor.cancelled).toBe(true)
    expect(database.getRun(run.id)?.run.status).toBe('paused')
    expect(database.getRun(run.id)?.run.checkpointPhase).toBe('planning')
    expect(database.getRun(run.id)?.run.error).toContain('可从检查点恢复')
  })

  it('从持久化合同检查点恢复并携带补充指令', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd())
    const executor = new FakeExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = database.createRun({ title: '恢复任务', objective: '继续实现', workspace: process.cwd() })
    database.updateRun(run.id, { status: 'paused', checkpointPhase: 'implementing', executionWorkspace: '/tmp/foreman-isolated',
      contract: { version: 1, summary: '恢复', assumptions: [], risks: [], steps: [
        { id: 's1', title: '继续', description: '继续工作', acceptanceCriteria: ['通过'], files: [], verificationCommands: [], status: 'approved' }
      ] } })

    orchestrator.resume(run.id, '不要修改公开接口')
    await waitFor(() => database.getRun(run.id)?.run.status === 'completed')

    expect(executor.calls.map((call) => call.role)).toEqual(['implementer', 'reviewer'])
    expect(executor.calls[0]?.prompt).toContain('不要修改公开接口')
  })

  it('从验证检查点恢复时复用实现证据而不重复执行 Implementer', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd()); const executor = new FakeExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = database.createRun({ title:'精确恢复',objective:'继续验证',workspace:process.cwd() })
    database.updateRun(run.id, { status:'paused',checkpointPhase:'verifying',executionWorkspace:'/tmp/foreman-isolated',reviewAttempt:1,
      contract:{version:1,summary:'恢复',assumptions:[],risks:[],steps:[{id:'s',title:'完成',description:'完成',acceptanceCriteria:['通过'],files:[],verificationCommands:[],status:'approved'}]},
      implementationReport:{summary:'已有实现',filesChanged:['src/a.ts'],commandsRun:[],unresolved:[]} })
    orchestrator.resume(run.id); await waitFor(()=>database.getRun(run.id)?.run.status==='completed')
    expect(database.getRun(run.id)?.run.error).toBeFalsy()
    expect(executor.calls.map((call)=>call.role)).toEqual(['reviewer'])
    expect(database.getRun(run.id)?.run.reviewAttempt).toBe(1)
  })

  it('模型协议格式错误时执行一次受限修复', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd()); const executor = new RepairingExecutor(); const events: string[] = []
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), (event) => events.push(event.message))
    const run = orchestrator.start({ title: '修复协议', objective: '生成合同', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    expect(executor.calls.filter((call) => call.role === 'planner')).toHaveLength(2)
    expect(events).toContain('模型输出协议无效，正在请求一次格式修复')
  })

  it('取消发生在协议解码边界时不再启动格式修复调用', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd()); const executor = new CancelRaceExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title:'取消竞态', objective:'不要继续调用模型', workspace:process.cwd() })
    await waitFor(() => executor.calls === 1)

    orchestrator.cancel(run.id)
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(database.getRun(run.id)?.run.status).toBe('cancelled')
    expect(executor.calls).toBe(1)
  })

  it('把角色显式选择的原生 Skill 注入执行上下文', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd()); const executor = new FakeExecutor(); const settings = database.getSettings()
    database.saveSettings({ ...settings, roles: { ...settings.roles, planner: { ...settings.roles.planner, skillMode: 'explicit', skills: ['$research', '$code-review'] } } })
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: 'Skill 任务', objective: '使用指定流程规划', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    expect(executor.calls[0]?.prompt).toContain('$research、$code-review')
    expect(executor.calls[0]?.prompt).toContain('先读取并遵循它们的完整说明')
  })

  it('暂停会终止当前执行并可从规划检查点恢复', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd()); const executor = new RecoverableExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '暂停任务', objective: '测试暂停恢复', workspace: process.cwd() })
    await waitFor(() => executor.calls.length === 1)
    await orchestrator.pause(run.id)
    expect(database.getRun(run.id)?.run).toMatchObject({ status: 'paused', checkpointPhase: 'planning' })

    orchestrator.resume(run.id, '恢复后先检查状态')
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    expect(database.getRun(run.id)?.run.contract?.summary).toBe('恢复后的合同')
  })

  it('未授权执行器会安全暂停并保留可恢复检查点', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd()); const executor = new UnauthorizedExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '授权任务', objective: '等待用户登录', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'paused')
    expect(database.getRun(run.id)?.run).toMatchObject({ status: 'paused', checkpointPhase: 'planning', pauseReason: 'authorization' })
  })

  it('恢复时把新补充内容追加到已有任务上下文而不是覆盖', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd()); const executor = new FakeExecutor()
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = database.createRun({ title: '追加恢复', objective: '原始目标', workspace: process.cwd() })
    database.updateRun(run.id, { status: 'paused', checkpointPhase: 'planning', additionalInstructions: '第一次补充' })
    orchestrator.resume(run.id, '第二次补充')
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    expect(database.getRun(run.id)?.run.additionalInstructions).toContain('第一次补充')
    expect(database.getRun(run.id)?.run.additionalInstructions).toContain('第二次补充')
    expect(executor.calls[0]?.prompt).toContain('第一次补充')
    expect(executor.calls[0]?.prompt).toContain('第二次补充')
  })

  it('人工审核门禁持久等待且批准命令只完成一次', async () => {
    const database = new ForemanDatabase(':memory:', process.cwd()); const executor = new FakeExecutor(); const settings = database.getSettings()
    database.saveSettings({ ...settings, approvals: { ...settings.approvals, reviewer: { autoApprove: false, minConfidence: .9 } } })
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([executor]), new FakeWorkspace(), () => {})
    const run = orchestrator.start({ title: '人工审核', objective: '需要明确批准', workspace: process.cwd() })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_approval')
    const contract = database.getRun(run.id)!.run.contract!
    orchestrator.command(run.id, { type: 'approve_plan', contract })
    await waitFor(() => database.getRun(run.id)?.run.status === 'awaiting_review_approval')
    const reviewerCalls = executor.calls.filter((call) => call.role === 'reviewer').length
    await orchestrator.command(run.id, { type: 'approve_review' })
    expect(database.getRun(run.id)?.run.status).toBe('completed')
    expect(executor.calls.filter((call) => call.role === 'reviewer')).toHaveLength(reviewerCalls)
  })
})

async function waitFor(predicate: () => boolean, timeout = 1000) {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeout) throw new Error('等待编排完成超时')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
