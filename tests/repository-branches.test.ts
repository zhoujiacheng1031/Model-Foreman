import { describe, expect, it } from 'vitest'
import { ForemanDatabase } from '../src/main/storage/database'
import { branchSwitchWorkBlocker } from '../src/shared/repository-branches'
import { branchSwitchSchema } from '../src/main/validation'

describe('project branch work boundary', () => {
  it('keeps pending task deliveries and active goals on their original project branch', () => {
    const db = new ForemanDatabase(':memory:', '/repo')
    const run = db.createRun({ workspace: '/repo', title: 'pending', objective: 'keep source' })
    expect(branchSwitchWorkBlocker('/repo', [run], [])).toContain('未交付')
    expect(branchSwitchWorkBlocker('/other', [run], [])).toBeUndefined()
    expect(branchSwitchWorkBlocker('/repo', [{ ...run, status: 'completed' }], [])).toContain('未交付')
    expect(branchSwitchWorkBlocker('/repo', [{ ...run, resolution: 'merged' }], [])).toBeUndefined()
    expect(branchSwitchWorkBlocker('/repo', [{ ...run, status: 'cancelled' }], [])).toBeUndefined()
    const goal = db.createGoal({ title: 'goal', objective: 'work', workspace: '/repo', successCriteria: ['done'], constraints: [], priority: 1, maxIterations: 2, maxTaskAttempts: 1 }, 'fixture-fingerprint').goal
    expect(branchSwitchWorkBlocker('/repo', [], [goal])).toContain('暂停目标')
    expect(branchSwitchWorkBlocker('/repo', [], [{ ...goal, status: 'paused' }])).toBeUndefined()
  })
  it('requires the full observed head and source branch for switch requests', () => {
    expect(branchSwitchSchema.safeParse({ workspace: '/repo', branch: 'feature', expectedHead: 'short' }).success).toBe(false)
    expect(branchSwitchSchema.safeParse({ workspace: '/repo', branch: 'feature', expectedHead: 'a'.repeat(40), expectedBranch: 'main' }).success).toBe(true)
  })
})
