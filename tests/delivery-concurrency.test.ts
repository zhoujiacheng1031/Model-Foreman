import { describe, expect, it, vi } from 'vitest'
import { DeliveryService } from '../src/main/delivery'
import { ForemanDatabase } from '../src/main/storage/database'
import { Orchestrator } from '../src/main/orchestrator'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { RunLifecycleService } from '../src/main/run-lifecycle'
import type { WorkspaceManager } from '../src/main/workspace/types'
import type { AgentExecutor, ExecuteResult } from '../src/main/executors/types'
import { ForemanMemoryModule } from '../src/main/memory/memory-module'

function fixture() {
  const db = new ForemanDatabase(':memory:', '/repo')
  const settings = db.getSettings(); settings.memory.enabled = false; db.saveSettings(settings)
  const create = () => {
    const run = db.createRun({ title: '交付互斥', objective: '安全交付', workspace: '/repo' })
    db.updateRun(run.id, { status: 'completed', executionWorkspace: '/tmp/fixture', branch: 'foreman/test', baseCommit: 'base',
      implementationReport: { summary: '实现完成', filesChanged: [], commandsRun: [], unresolved: [] },
      reviewDecision: { verdict: 'approved', summary: '通过', findings: [], confidence: 1 },
      verification: { origin: 'foreman-local-verifier', status: 'passed', passed: true, commit: 'base', workspaceFingerprint: 'tree', contentTree: 'tree',
        startedAt: '', completedAt: '', checks: [{ command: 'check', exitCode: 0, passed: true, durationMs: 1, output: 'ok' }] } })
    return db.getRun(run.id)!.run
  }
  let release!: () => void
  let entered!: () => void
  const inspecting = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  let inspections = 0
  const manager = { prepare: vi.fn(), assertDeliveryEvidence: vi.fn(async () => {}),
    inspect: vi.fn(async () => { if (inspections++ === 0) { entered(); await gate } return { diff: '', stat: '', filesChanged: 0, additions: 0, deletions: 0 } }),
    merge: vi.fn(async () => ({ commit: 'delivered' })), discard: vi.fn(async () => ({})) } satisfies WorkspaceManager
  const delivery = new DeliveryService(db, manager, () => {})
  const orchestrator = new Orchestrator(db, new ExecutorRegistry([]), manager, () => {})
  const lifecycle = new RunLifecycleService(db, orchestrator, delivery)
  return { db, create, manager, delivery, orchestrator, lifecycle, inspecting, release }
}

describe('交付期间的跨入口互斥', () => {
  it.each(['pause', 'cancel'] as const)('%s 已记录但执行器尚未退出时不能删除工作区，退出后可正常删除', async action => {
    const f = fixture()
    f.manager.prepare.mockResolvedValue({ path: '/tmp/fixture', branch: 'foreman/test', baseCommit: 'base', isolated: true, sourceDirty: false, initializedRepository: false })
    let finish!: (result: ExecuteResult) => void
    let began!: () => void
    const started = new Promise<void>(resolve => { began = resolve })
    const executor: AgentExecutor = { kind: 'codex', probe: async () => ({ installed: true, executable: 'fixture', version: 'test' }), cancel() {},
      execute: () => new Promise(resolve => { finish = resolve; began() }) }
    const orchestrator = new Orchestrator(f.db, new ExecutorRegistry([executor]), f.manager, () => {})
    const run = orchestrator.start({ title: '停止后清理', objective: '等待执行器退出', workspace: '/repo' })
    await started
    const pausing = action === 'pause' ? orchestrator.pause(run.id) : undefined
    if (action === 'cancel') orchestrator.cancel(run.id)
    try {
      expect(f.db.getRun(run.id)?.run.status).toBe(action === 'pause' ? 'paused' : 'cancelled')
      await expect(f.delivery.discard(run.id)).rejects.toThrow('尚未结束')
      await expect(f.lifecycle.delete(run.id)).rejects.toThrow('尚未结束')
      expect(f.manager.discard).not.toHaveBeenCalled()
    } finally { finish({ output: '已停止', exitCode: 1 }); await pausing; await new Promise(resolve => setImmediate(resolve)) }
    await f.lifecycle.delete(run.id)
    expect(f.manager.discard).toHaveBeenCalledTimes(1)
    expect(f.db.getRun(run.id)).toBeNull()
  })

  it('合并完成但记忆与交付记录仍在处理时不能删除任务', async () => {
    const f = fixture(); const run = f.create(); f.release()
    const memory = new ForemanMemoryModule(f.db)
    let finish!: () => void
    let began!: () => void
    const writing = new Promise<void>(resolve => { began = resolve })
    vi.spyOn(memory, 'captureVerifiedOutcome').mockImplementation(() => new Promise(resolve => { finish = () => resolve([]); began() }))
    const pending = new DeliveryService(f.db, f.manager, () => {}, memory).merge(run.id)
    await writing
    try {
      expect(f.db.getRun(run.id)?.run.resolution).toBe('merged')
      await expect(f.lifecycle.delete(run.id)).rejects.toThrow('交付')
      expect(f.db.getRun(run.id)).not.toBeNull()
    } finally { finish(); await pending }
    await f.lifecycle.delete(run.id)
    expect(f.db.getRun(run.id)).toBeNull()
  })

  it.each(['merge', 'discard', 'reverify', 'delete'] as const)('合并检查未完成时拒绝 %s，保留审核证据和任务', async action => {
    const f = fixture(); const run = f.create(); const pending = f.delivery.merge(run.id)
    await f.inspecting
    try {
      const other = new DeliveryService(f.db, f.manager, () => {})
      const invoke = action === 'merge' ? () => other.merge(run.id) : action === 'discard' ? () => other.discard(run.id)
        : action === 'reverify' ? () => f.orchestrator.command(run.id, { type: 'reverify' }) : () => f.lifecycle.delete(run.id)
      await expect(invoke()).rejects.toThrow('交付')
      expect(f.db.getRun(run.id)?.run).toMatchObject({ status: 'completed', verification: run.verification })
      expect(f.manager.discard).not.toHaveBeenCalled()
    } finally { f.release(); await pending.catch(() => {}) }
    expect(f.manager.merge).toHaveBeenCalledTimes(1)
    expect(f.db.getRun(run.id)?.run.resolution).toBe('merged')
  })

  it('交付中取消不能把即将交付的任务改为 cancelled', async () => {
    const f = fixture(); const run = f.create(); const pending = f.delivery.merge(run.id)
    await f.inspecting
    try {
      expect(() => f.orchestrator.cancel(run.id)).toThrow('交付')
      expect(f.db.getRun(run.id)?.run.status).toBe('completed')
    } finally { f.release(); await pending }
  })

  it('共享源仓库的另一个交付也不能同时删除工作区', async () => {
    const f = fixture(); const first = f.create(); const second = f.create(); const pending = f.delivery.merge(first.id)
    await f.inspecting
    try { await expect(f.delivery.discard(second.id)).rejects.toThrow('交付') }
    finally { f.release(); await pending }
    expect(f.manager.discard).not.toHaveBeenCalled()
    expect(f.db.getRun(second.id)?.run.resolution ?? 'open').toBe('open')
    await f.delivery.discard(second.id)
    expect(f.db.getRun(second.id)?.run.resolution).toBe('discarded')
  })

  it('交付检查失败后释放互斥，不妨碍重试', async () => {
    const f = fixture(); const run = f.create()
    f.manager.assertDeliveryEvidence.mockRejectedValueOnce(new Error('文件已变化'))
    const pending = f.delivery.merge(run.id); f.release()
    await expect(pending).rejects.toThrow('文件已变化')
    await f.delivery.merge(run.id)
    expect(f.manager.merge).toHaveBeenCalledTimes(1)
    expect(f.db.getRun(run.id)?.run.resolution).toBe('merged')
  })
})
