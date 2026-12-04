import { describe, expect, it } from 'vitest'
import { defaultSettings } from '../src/main/storage/database'
import { runRoleProgress } from '../src/renderer/src/run-focus'
import { initialRunTab } from '../src/renderer/src/run-presentation'
import type { RunSummary } from '../src/shared/contracts'

const run = (patch: Partial<RunSummary> = {}): RunSummary => ({ id: 'focus', title: '登录', objective: '补充校验', workspace: '/repo', status: 'implementing', createdAt: '', updatedAt: '', ...patch })

describe('focused task evidence', () => {
  it('keeps skipped, failed and paused verification distinct from a successful check', () => {
    const settings = defaultSettings('/repo')
    const skipped = runRoleProgress(run({ status: 'completed', verification: { origin: 'foreman-local-verifier', status: 'skipped', passed: true, checks: [], commit: '', workspaceFingerprint: '', startedAt: '', completedAt: '' } }), settings)[2]
    expect(skipped).toMatchObject({ state: 'skipped', status: '已跳过', source: 'Foreman · 本地命令' })
    expect(runRoleProgress(run({ status: 'failed', checkpointPhase: 'verifying' }), settings)[2]).toMatchObject({ state: 'failed', status: '失败' })
    expect(runRoleProgress(run({ status: 'paused', checkpointPhase: 'verifying' }), settings)[2]).toMatchObject({ state: 'stopped', status: '已暂停' })
  })

  it('uses recorded execution identities and identifies fallback settings as current configuration', () => {
    const settings = defaultSettings('/repo')
    const metric = { id: 'm', stage: 'planner' as const, label: '规划', attempt: 1, status: 'completed' as const, executor: 'claude', model: 'historical-planner', startedAt: '', completedAt: '', durationMs: 1, inputTokens: 0, outputTokens: 0, costUsd: 0, resourceDetail: '' }
    const rows = runRoleProgress(run({ stageMetrics: [metric] }), settings)
    expect(rows[0].source).toBe('historical-planner')
    expect(rows[3].source).toContain('当前配置')
    expect(rows[2].source).not.toContain('Codex')
  })

  it('opens the evidence dock during execution while preserving selected tabs and approval gates', () => {
    expect(initialRunTab(run())).toBe('evidence')
    expect(initialRunTab(run(), 'logs')).toBe('logs')
    expect(initialRunTab(run({ status: 'awaiting_approval' }), 'evidence')).toBe('plan')
    expect(initialRunTab(run({ status: 'failed' }))).toBe('logs')
  })
})
