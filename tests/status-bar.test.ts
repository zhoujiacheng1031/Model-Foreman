import { describe, expect, it } from 'vitest'
import { defaultSettings } from '../src/main/storage/database'
import { connectorStatus, repositoryStatus } from '../src/renderer/src/status-bar'
import type { ExecutorCapability, RepositoryInspection } from '../src/shared/contracts'

const repository = (patch: Partial<RepositoryInspection> = {}): RepositoryInspection => ({ connected: true, hasCommits: true, bootstrapEligible: false, workspace: '/repo', branch: 'main', detached: false, ahead: 0, behind: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0, clean: true, branches: [], message: '', ...patch })
const cli = (kind: ExecutorCapability['kind'], authenticated = false): ExecutorCapability => ({ kind, installed: true, authenticated, executable: kind, version: 'fixture', authenticationMessage: '' })

describe('global status bar presentation', () => {
  it('does not present an installed CLI or a configured API as a successful model connection', () => {
    const settings = defaultSettings('/repo')
    expect(connectorStatus(settings, [cli('codex')])).toMatchObject({ label: '未就绪', state: 'pending' })
    settings.roles.planner.executor = settings.roles.implementer.executor = settings.roles.reviewer.executor = 'custom'
    expect(connectorStatus(settings, [cli('codex', true)])).toMatchObject({ label: '待检测', state: 'pending' })
  })

  it('counts each configured connector once and keeps ZCode pending its actual preflight', () => {
    const settings = defaultSettings('/repo')
    settings.execution = { maxParallelAgents: 3, agents: [{ ...settings.roles.implementer, executor: 'claude' }, { ...settings.roles.implementer, executor: 'zcode' }, settings.roles.implementer] }
    const result = connectorStatus(settings, [cli('codex', true), cli('claude'), cli('zcode', true)])
    expect(result.label).toBe('1/3 已登录')
    expect(result.detail).toContain('实际模型调用能力需在连接器中检测')
    settings.execution.maxParallelAgents = 1
    expect(connectorStatus(settings, [cli('codex', true)])).toMatchObject({ label: '1/1 已登录', state: 'ready' })
  })

  it('distinguishes local changes and conflicts without claiming an untracked branch is synchronized', () => {
    const clean = repositoryStatus(repository())
    expect(clean.changes).toBe('工作区干净')
    expect(clean.detail).toContain('未设置上游分支')
    const changed = repositoryStatus(repository({ staged: 1, unstaged: 2, untracked: 3, clean: false, upstream: 'origin/main', ahead: 2, behind: 1 }))
    expect(changed.changes).toBe('6 处改动')
    expect(changed.detail).toContain('领先 2 · 落后 1')
    expect(repositoryStatus(repository({ conflicts: 2 })).changes).toBe('2 个冲突')
  })

  it('labels detached HEAD and disconnected Git independently of a previously known branch', () => {
    expect(repositoryStatus(repository({ detached: true, head: '1234567890' })).branch).toBe('游离 HEAD 1234567')
    expect(repositoryStatus(repository({ connected: false })).branch).toBe('未连接 Git')
  })
})
