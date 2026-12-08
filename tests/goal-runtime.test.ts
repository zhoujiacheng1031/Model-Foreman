import { rmSync } from './helpers/database'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AgentExecutor, ExecuteRequest } from '../src/main/executors/types'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { Orchestrator } from '../src/main/orchestrator'
import { ForemanDatabase } from './helpers/database'
import type { WorkspaceManager } from '../src/main/workspace/types'
import { DeliveryService } from '../src/main/delivery'
import { DurableScheduler, GoalRuntime } from '../src/main/goals'

class GoalExecutor implements AgentExecutor {
  readonly kind = 'codex' as const
  readonly calls: ExecuteRequest[] = []
  async probe() { return { installed:true, executable:'fake', version:'test' } }
  cancel() {}
  async execute(request: ExecuteRequest) {
    this.calls.push(request)
    const output = request.role === 'planner' ? { version:1, summary:'执行目标任务', assumptions:[], risks:[], steps:[{ id:'s1', title:'实现', description:'完成', acceptanceCriteria:['通过'], files:[], verificationCommands:[], status:'pending' }] }
      : request.role === 'reviewer' ? { verdict:'approved', summary:'通过', findings:[], confidence:.98 }
      : { summary:'完成', filesChanged:[], commandsRun:[], unresolved:[] }
    return { output: JSON.stringify(output), exitCode:0 }
  }
}
class GoalWorkspace implements WorkspaceManager {
  merges = 0
  async assertDeliveryEvidence() {}
  async prepare() { return { path:'/tmp/goal-runtime', branch:`foreman/goal-${this.merges}`, baseCommit:'base', isolated:true, sourceDirty:false, initializedRepository:false } }
  async inspect() { return { diff:'', stat:'', filesChanged:0, additions:0, deletions:0 } }
  async merge() { this.merges += 1; return { commit:`commit-${this.merges}` } }
  async discard() { return {} }
}

function harness(fingerprint = async () => 'stable') {
  const db = new ForemanDatabase(':memory:', process.cwd()); const workspace = new GoalWorkspace()
  const verification = { cancel() {}, verify: async () => ({ origin: 'foreman-local-verifier' as const, status: 'passed' as const, passed: true,
    commit: 'fixture', workspaceFingerprint: 'fixture', startedAt: '', completedAt: '', checks: [{ command: 'fixture-check', exitCode: 0, passed: true, durationMs: 1, output: 'ok' }] }) }
  const executor = new GoalExecutor()
  const orchestrator = new Orchestrator(db, new ExecutorRegistry([executor]), workspace, () => {}, undefined, undefined, verification)
  const delivery = new DeliveryService(db, workspace, () => {})
  return { db, workspace, executor, orchestrator, delivery, runtime:new GoalRuntime(db, orchestrator, delivery, fingerprint) }
}
const input = { title:'长期目标', objective:'完成两个可验证结果', workspace:process.cwd(), successCriteria:['能力 A 完成','能力 B 完成'], constraints:['保持兼容'], priority:50, maxIterations:10, maxTaskAttempts:2 }

describe('GoalRuntime', () => {
  it('其他任务交付占用期间等待下次调度，不把短暂占用记为目标阻塞', async () => {
    const h = harness(); const created = await h.runtime.create({ ...input, successCriteria: ['一个结果'] })
    const runId = created.tasks[0].runId!
    await waitFor(() => h.db.getRun(runId)?.run.status === 'awaiting_approval')
    await h.orchestrator.command(runId, { type: 'approve_plan', contract: h.db.getRun(runId)!.run.contract! })
    await waitFor(() => h.db.getRun(runId)?.run.status === 'completed')
    const ready = h.db.getRun(runId)!.run
    const other = h.db.createRun({ title: '手动交付', objective: '占用交付边界', workspace: process.cwd() })
    h.db.updateRun(other.id, { status: 'completed', implementationReport: ready.implementationReport, reviewDecision: ready.reviewDecision, verification: ready.verification })
    let finish!: () => void; let began!: () => void
    const inspecting = new Promise<void>(resolve => { began = resolve })
    vi.spyOn(h.workspace, 'inspect').mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ diff: '', stat: '', filesChanged: 0, additions: 0, deletions: 0 }); began() }))
    const manualDelivery = h.delivery.merge(other.id)
    await inspecting
    try {
      await h.runtime.tick(created.goal.id)
      expect(h.runtime.get(created.goal.id)?.goal.status).toBe('active')
      expect(h.runtime.get(created.goal.id)?.tasks[0].status).toBe('running')
      expect(h.db.getRun(runId)?.run.resolution ?? 'open').toBe('open')
    } finally { finish(); await manualDelivery }
    await h.runtime.tick(created.goal.id)
    expect(h.runtime.get(created.goal.id)?.goal.status).toBe('completed')
    expect(h.db.getRun(runId)?.run.resolution).toBe('merged')
  })

  it('工作台暂停与恢复同步目标状态，留空恢复仍等待批准，补充要求重新规划', async () => {
    const h = harness(); const detail = await h.runtime.create(input)
    const runId = detail.tasks[0].runId!
    await waitFor(() => h.db.getRun(runId)?.run.status === 'awaiting_approval')
    await h.runtime.pauseRun(runId)
    expect(h.runtime.get(detail.goal.id)?.goal.status).toBe('paused')
    expect(() => h.orchestrator.resume(runId)).toThrow('长期目标')
    await h.runtime.resumeRun(runId)
    expect(h.runtime.get(detail.goal.id)?.goal.status).toBe('waiting_approval')
    expect(h.executor.calls).toHaveLength(1)
    await h.runtime.pauseRun(runId)
    await h.runtime.resumeRun(runId, '新增约束：保持接口兼容')
    await waitFor(() => h.executor.calls.length === 2 && h.db.getRun(runId)?.run.status === 'awaiting_approval')
    expect(h.executor.calls[1].prompt).toContain('保持接口兼容')
    expect(h.runtime.get(detail.goal.id)?.goal.status).toBe('active')
    await h.runtime.tick(detail.goal.id)
    expect(h.runtime.get(detail.goal.id)?.goal.status).toBe('waiting_approval')
  })

  it('批准计划前重新核对目标预算，拒绝后保留合同且不调用执行模型', async () => {
    const h = harness(); const detail = await h.runtime.create({ ...input, tokenBudget: 100 })
    const runId = detail.tasks[0].runId!
    await waitFor(() => h.db.getRun(runId)?.run.status === 'awaiting_approval')
    h.db.updateRun(runId, { usageTokens: 100 })
    await expect(h.orchestrator.command(runId, { type: 'approve_plan', contract: h.db.getRun(runId)!.run.contract! })).rejects.toThrow('Token 预算已耗尽')
    expect(h.db.getRun(runId)?.run.status).toBe('awaiting_approval')
    expect(h.runtime.get(detail.goal.id)?.goal.status).toBe('failed')
    expect(h.executor.calls.map(call => call.role)).toEqual(['planner'])
  })

  it('目标因外部变动使证据失效后，直接恢复不能绕过重新验证', async () => {
    const h = harness(); const detail = h.db.createGoal(input, 'stable')
    h.db.updateGoalTask(detail.tasks[0].id, { status: 'invalidated' })
    h.db.updateGoal(detail.goal.id, { status: 'paused' })
    await expect(h.runtime.command(detail.goal.id, 'resume')).rejects.toThrow('重新验证')
    expect(h.runtime.get(detail.goal.id)?.goal.status).toBe('paused')
    expect(h.executor.calls).toHaveLength(0)
  })

  it.each(['pause', 'cancel'] as const)('工作区检查尚未结束时 %s，检查返回后不启动新任务', async command => {
    let release!: (value: string) => void
    const h = harness(() => new Promise<string>(resolve => { release = resolve }))
    const detail = h.db.createGoal(input, 'stable')
    const advancing = h.runtime.tick(detail.goal.id)
    await h.runtime.command(detail.goal.id, command)
    release('external-change')
    await advancing
    expect(h.runtime.get(detail.goal.id)?.goal.status).toBe(command === 'pause' ? 'paused' : 'cancelled')
    expect(h.db.listRuns()).toHaveLength(0)
    expect(h.executor.calls).toHaveLength(0)
  })

  it.each(['pause', 'cancel'] as const)('失败重试检查期间 %s，不重新激活目标或替换原任务', async command => {
    let release!: (value: string) => void
    let checks = 0
    const h = harness(() => checks++ === 0 ? new Promise<string>(resolve => { release = resolve }) : Promise.resolve('stable'))
    const detail = h.db.createGoal(input, 'stable'); const task = detail.tasks[0]
    const run = h.db.createRun({ title: '失败现场', objective: '等待恢复检查', workspace: process.cwd() })
    h.db.updateRun(run.id, { status: 'failed' })
    h.db.updateGoalTask(task.id, { status: 'running', runId: run.id, attempt: 1 })
    h.db.updateGoal(detail.goal.id, { currentTaskId: task.id })
    const advancing = h.runtime.tick(detail.goal.id)
    await h.runtime.command(detail.goal.id, command)
    release('stable')
    await advancing
    expect(h.runtime.get(detail.goal.id)?.goal.status).toBe(command === 'pause' ? 'paused' : 'cancelled')
    expect(h.runtime.get(detail.goal.id)?.tasks[0].runId).toBe(run.id)
    expect(h.db.listRuns()).toHaveLength(1)
  })

  it.each(['pause', 'cancel'] as const)('交付完成回写时保留用户 %s，保存交付证据但不启动下一节点', async command => {
    const h = harness(); const detail = await h.runtime.create(input); const runId = detail.tasks[0].runId!
    await waitFor(() => h.db.getRun(runId)?.run.status === 'awaiting_approval')
    await h.orchestrator.command(runId, { type: 'approve_plan', contract: h.db.getRun(runId)!.run.contract! })
    await waitFor(() => h.db.getRun(runId)?.run.status === 'completed')
    let release!: (value: { commit: string }) => void
    vi.spyOn(h.workspace, 'merge').mockImplementation(() => new Promise(resolve => { release = resolve }))
    const advancing = h.runtime.tick(detail.goal.id)
    await waitFor(() => !!release)
    await h.runtime.command(detail.goal.id, command)
    release({ commit: 'delivered-before-pause' })
    await advancing
    expect(h.runtime.get(detail.goal.id)?.goal.status).toBe(command === 'pause' ? 'paused' : 'cancelled')
    expect(h.db.getRun(runId)?.run.status).toBe('completed')
    expect(h.runtime.get(detail.goal.id)?.tasks[0]).toMatchObject({ status: 'completed', evidence: { merged: true } })
    expect(h.db.listRuns()).toHaveLength(1)
  })
  it.each(['user', 'preflight', 'interrupted'] as const)('调度器保留 %s 暂停，直到用户明确恢复', async pauseReason => {
    const h = harness(); const detail = h.db.createGoal(input, 'stable'); const task = detail.tasks[0]
    const run = h.db.createRun({ title: '暂停任务', objective: '等待处理', workspace: process.cwd() })
    h.db.updateRun(run.id, { status: 'paused', checkpointPhase: 'planning', pauseReason, error: '等待用户处理' })
    h.db.updateGoalTask(task.id, { status: 'running', runId: run.id, attempt: 1 })
    h.db.updateGoal(detail.goal.id, { currentTaskId: task.id })
    const resume = vi.spyOn(h.orchestrator, 'resume')
    const scheduler = new DurableScheduler(h.runtime)
    await scheduler.tick(); await scheduler.tick()
    expect(resume).not.toHaveBeenCalled()
    expect(h.db.getRun(run.id)?.run.status).toBe('paused')
    expect(h.runtime.get(detail.goal.id)?.goal).toMatchObject({ status: 'paused', terminalReason: expect.stringContaining('等待用户处理') })
  })

  it.each(['token', 'cost', 'time', 'iterations'] as const)('恢复前先检查 %s 预算，耗尽时不启动子任务', async budget => {
    const h = harness(); const detail = h.db.createGoal({ ...input, tokenBudget: 100, costBudgetUsd: 1, timeBudgetSeconds: 10 }, 'stable'); const task = detail.tasks[0]
    const run = h.db.createRun({ title: '预算门禁', objective: '不能越过预算', workspace: process.cwd() })
    h.db.updateRun(run.id, { status: 'paused', checkpointPhase: 'planning', ...(budget === 'token' ? { usageTokens: 100 } : {}), ...(budget === 'cost' ? { costUsd: 1 } : {}) })
    h.db.updateGoalTask(task.id, { status: 'running', runId: run.id, attempt: 1 })
    h.db.updateGoal(detail.goal.id, { status: 'paused', currentTaskId: task.id, ...(budget === 'iterations' ? { iteration: input.maxIterations } : {}) })
    const resume = vi.spyOn(h.orchestrator, 'resume')
    const now = budget === 'time' ? vi.spyOn(Date, 'now').mockReturnValue(Date.parse(detail.goal.createdAt) + 11_000) : undefined
    try {
      const result = await h.runtime.command(detail.goal.id, 'resume')
      expect(resume).not.toHaveBeenCalled()
      expect(result.goal.status).toBe('failed')
      expect(result.goal.terminalReason).toContain('耗尽')
      expect(h.db.getRun(run.id)?.run.status).toBe('paused')
    } finally { now?.mockRestore() }
  })

  it('等待审核保持可批准状态，跳过验证的已完成任务不能触发自动合并', async () => {
    const h = harness()
    const detail = h.db.createGoal(input, 'stable')
    const task = detail.tasks[0]
    const run = h.db.createRun({ title: '审核等待', objective: '等待真实验证', workspace: process.cwd() })
    h.db.updateRun(run.id, { status: 'awaiting_review_approval' })
    h.db.updateGoalTask(task.id, { status: 'running', runId: run.id, attempt: 1 })
    h.db.updateGoal(detail.goal.id, { currentTaskId: task.id })
    await h.runtime.tick(detail.goal.id)
    expect(h.runtime.get(detail.goal.id)?.goal.status).toBe('waiting_approval')
    h.db.updateRun(run.id, { status: 'completed', verification: { origin: 'foreman-local-verifier', status: 'skipped', passed: false,
      commit: 'fixture', workspaceFingerprint: 'fixture', checks: [], startedAt: '', completedAt: '' } })
    await h.runtime.tick(detail.goal.id)
    expect(h.workspace.merges).toBe(0)
    expect(h.runtime.get(detail.goal.id)?.goal).toMatchObject({ status: 'blocked', terminalReason: expect.stringContaining('独立验证') })
  })
  it('从普通空文件夹创建长期目标时先建立稳定 Git 基线', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'foreman-empty-goal-'))
    try {
      const db = new ForemanDatabase(':memory:', folder); const workspace = new GoalWorkspace()
      const orchestrator = new Orchestrator(db, new ExecutorRegistry([new GoalExecutor()]), workspace, () => {})
      const runtime = new GoalRuntime(db, orchestrator, new DeliveryService(db, workspace, () => {}))

      const created = await runtime.create({ ...input, workspace:folder, successCriteria:['建立项目骨架'] })

      expect(created.goal.workspaceFingerprint).toMatch(/^[a-f0-9]{64}$/)
      expect(execFileSync('git', ['-C', folder, 'log', '-1', '--pretty=%s'], { encoding:'utf8' }).trim()).toBe('chore: initialize Model Foreman workspace')
    } finally { rmSync(folder, { recursive:true, force:true }) }
  })

  it('从成功标准生成有序任务图并以持久化 tick 推进到确定性完成', async () => {
    const h = harness(); const created = await h.runtime.create(input)
    expect(created.tasks).toHaveLength(2); expect(created.tasks[1].dependencies).toEqual([created.tasks[0].id])
    for (let index=0; index<2; index += 1) {
      await waitFor(async () => { await h.runtime.tick(created.goal.id); return h.runtime.get(created.goal.id)?.goal.status === 'waiting_approval' })
      const detail = h.runtime.get(created.goal.id)!; const task = detail.tasks.find((item) => item.id === detail.goal.currentTaskId)!
      const run = h.db.getRun(task.runId!)!.run
      h.orchestrator.updateContract(run.id, { ...run.contract!, steps:run.contract!.steps.map((step) => ({...step,status:'approved'})) })
      h.orchestrator.approve(run.id); await waitFor(() => h.db.getRun(run.id)?.run.status === 'completed')
      await h.runtime.tick(created.goal.id)
    }
    await h.runtime.tick(created.goal.id)
    const finished = h.runtime.get(created.goal.id)!
    expect(finished.goal).toMatchObject({ status:'completed', iteration:2 })
    expect(finished.tasks.every((task) => task.evidence?.merged && task.evidence.reviewerVerdict === 'approved')).toBe(true)
    expect(h.workspace.merges).toBe(2)
  })

  it('外部工作区变化会暂停目标并使已有证据失效', async () => {
    let fingerprint = 'before'; const h = harness(async () => fingerprint)
    const detail = h.db.createGoal(input, fingerprint); const first = detail.tasks[0]
    h.db.updateGoalTask(first.id, { status:'completed', evidence:{ runId:'r1', merged:true, reviewerVerdict:'approved',verificationStatus:'passed' } })
    fingerprint = 'external-change'; await h.runtime.tick(detail.goal.id)
    const changed = h.runtime.get(detail.goal.id)!
    expect(changed.goal.status).toBe('paused'); expect(changed.goal.terminalReason).toContain('工作区变化')
    expect(changed.tasks[0].status).toBe('invalidated')
  })

  it('预算耗尽具有明确终止原因，Scheduler 不使用常驻权威状态', async () => {
    const h = harness(); const detail = h.db.createGoal({ ...input, maxIterations:1 }, 'stable')
    h.db.updateGoal(detail.goal.id, { iteration:1 }); await h.runtime.tick(detail.goal.id)
    expect(h.runtime.get(detail.goal.id)?.goal).toMatchObject({ status:'failed', terminalReason:'最大 Goal 循环次数已耗尽' })
    const scheduler = new DurableScheduler(h.runtime, 5); await scheduler.tick(); scheduler.start(); scheduler.stop()
  })

  it('累计的模型 token 用量会阻止下一次 Goal 调度', async () => {
    const h=harness(); const detail=h.db.createGoal({ ...input,tokenBudget:1000 },'stable'); const first=detail.tasks[0]
    const run=h.db.createRun({title:'usage',objective:'usage',workspace:process.cwd()}); h.db.updateRun(run.id,{usageTokens:1000})
    h.db.updateGoalTask(first.id,{status:'running',runId:run.id,attempt:1}); h.db.updateGoal(detail.goal.id,{currentTaskId:first.id})
    await h.runtime.tick(detail.goal.id)
    expect(h.runtime.get(detail.goal.id)?.goal).toMatchObject({status:'failed',terminalReason:'Token 预算已耗尽',tokensUsed:1000})
  })

  it('阻塞后的重新规划保留旧 run 用量并启动新的 Planner 循环', async () => {
    const h=harness(); const detail=h.db.createGoal(input,'stable'); const first=detail.tasks[0]
    const old=h.db.createRun({title:'old',objective:'old',workspace:process.cwd()}); h.db.updateRun(old.id,{status:'failed',usageTokens:321})
    h.db.updateGoalTask(first.id,{status:'blocked',runId:old.id,attempt:2}); h.db.updateGoal(detail.goal.id,{status:'blocked',currentTaskId:first.id})
    const replanned=await h.runtime.command(detail.goal.id,'replan'); const task=replanned.tasks[0]
    expect(replanned.goal.iteration).toBe(1); expect(task.runHistoryIds).toContain(old.id); expect(replanned.goal.tokensUsed).toBe(321)
    expect(task.status).toBe('running'); expect(task.runId).not.toBe(old.id)
  })
})

async function waitFor(predicate:()=>boolean|Promise<boolean>, timeout=1500) { const start=Date.now(); while(!await predicate()){ if(Date.now()-start>timeout) throw new Error('timeout'); await new Promise((resolve)=>setTimeout(resolve,5)) } }
