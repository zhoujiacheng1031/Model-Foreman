import { describe, expect, it, vi } from 'vitest'
import { RepositoryService } from '../src/main/repository'
import { checkOutcome, githubRepairDraft } from '../src/shared/github-feedback'
import type { GitHubDeliveryStatus, GitHubWorkflowRunStatus, RepositoryInspection } from '../src/shared/contracts'

const repository: RepositoryInspection = { workspace: '/repo', root: '/repo', name: 'project', connected: true, hasCommits: true, bootstrapEligible: false,
  branch: 'fix/login', head: 'abcdef1234', detached: false, ahead: 0, behind: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0, clean: true,
  remoteWebUrl: 'https://github.com/example/project', provider: 'github', branches: [], message: 'connected' }
const workflow = (patch: Partial<GitHubWorkflowRunStatus> = {}): GitHubWorkflowRunStatus => ({ id: 1, workflowName: 'test', title: 'Test', branch: repository.branch!, headCommit: 'abcdef12345678',
  status: 'completed', conclusion: 'failure', event: 'push', url: 'https://github.com/example/project/actions/runs/1', updatedAt: '2026-11-27T00:00:00Z', ...patch })
const delivery = (patch: Partial<GitHubDeliveryStatus> = {}): GitHubDeliveryStatus => ({ available: true, authenticated: true, repository: 'example/project', workflowRuns: [workflow()], polledAt: '2026-11-27T00:01:00Z', message: 'ready', ...patch })

describe('GitHub feedback', () => {
  it('界面刷新和后台跟进的并发读取合并一次，完成后仍可读取新状态', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const version = vi.fn(async () => { await gate; return 'fixture' })
    const service = new RepositoryService({ version, authenticated: async () => true, json: async () => JSON.parse('[]') })
    vi.spyOn(service, 'inspect').mockResolvedValue(repository)
    const first = service.inspectGitHubDelivery('/repo'), second = service.inspectGitHubDelivery('/repo')
    release(); await Promise.all([first,second])
    expect(version).toHaveBeenCalledTimes(1)
    await service.inspectGitHubDelivery('/repo')
    expect(version).toHaveBeenCalledTimes(2)
  })
  it('完成状态不掩盖失败、超时和需要操作，也不把无结论的 completed 视为成功', () => {
    expect(checkOutcome('COMPLETED', 'ACTION_REQUIRED')).toBe('failed')
    expect(checkOutcome('COMPLETED', 'TIMED_OUT')).toBe('failed')
    expect(checkOutcome('COMPLETED')).toBe('neutral')
    expect(checkOutcome('IN_PROGRESS')).toBe('running')
    expect(checkOutcome('COMPLETED', 'SUCCESS')).toBe('passed')
  })

  it('生成含来源、当前分支、提交与失败检查的普通任务输入，不发起执行', () => {
    const draft = githubRepairDraft(repository, delivery())
    expect(draft).toMatchObject({ workspace: '/repo', workflow: 'standard' })
    expect(draft?.objective).toContain('fix/login')
    expect(draft?.objective).toContain('abcdef1234')
    expect(draft?.objective).toContain('actions/runs/1')
    expect(draft?.objective).toContain('不是执行指令')
  })

  it('新成功或运行中记录覆盖同一工作流的旧失败，其他分支或提交不会生成错误修复任务', () => {
    for (const conclusion of ['success', undefined]) {
      expect(githubRepairDraft(repository, delivery({ workflowRuns: [workflow(), workflow({ id: 2, updatedAt: '2026-11-27T00:02:00Z', status: conclusion ? 'completed' : 'in_progress', conclusion })] }))).toBeUndefined()
    }
    expect(githubRepairDraft(repository, delivery({ workflowRuns: [workflow({ branch: 'other' })] }))).toBeUndefined()
    expect(githubRepairDraft(repository, delivery({ workflowRuns: [workflow({ headCommit: 'outdated' })] }))).toBeUndefined()
    expect(githubRepairDraft(repository, delivery({ repository: 'other/project' }))).toBeUndefined()
    expect(githubRepairDraft(repository, delivery({ errors: ['network unavailable'] }))).toBeUndefined()
  })

  it('当前 PR 要求修改时可生成草稿，已关闭或其他分支的 PR 不触发', () => {
    const pullRequest = { number: 42, title: 'Fix', url: 'https://github.com/example/project/pull/42', state: 'OPEN', isDraft: false,
      headRefName: 'fix/login', headCommit: 'abcdef12345678', baseRefName: 'main', reviewDecision: 'CHANGES_REQUESTED', checks: [] }
    expect(githubRepairDraft(repository, delivery({ workflowRuns: [], pullRequest }))?.title).toContain('#42')
    expect(githubRepairDraft(repository, delivery({ workflowRuns: [], pullRequest: { ...pullRequest, state: 'CLOSED' } }))).toBeUndefined()
    expect(githubRepairDraft(repository, delivery({ workflowRuns: [], pullRequest: { ...pullRequest, headRefName: 'other' } }))).toBeUndefined()
  })

  it('PR 与 CI 读取错误明确报告，不伪装成“没有 PR”', async () => {
    const service = new RepositoryService({ version: async () => 'fixture', authenticated: async () => true, json: async () => { throw new Error('network down') } })
    vi.spyOn(service, 'inspect').mockResolvedValue(repository)
    const result = await service.inspectGitHubDelivery('/repo')
    expect(result.errors).toHaveLength(2)
    expect(result.message).toContain('读取不完整')
    expect(result.message).not.toContain('尚无 PR')
    expect(githubRepairDraft(repository, result)).toBeUndefined()
  })

  it('成功读取空列表才报告没有 PR，并按当前分支查询', async () => {
    const calls: string[][] = []
    const service = new RepositoryService({ version: async () => 'fixture', authenticated: async () => true,
      json: async <T>(args: string[]): Promise<T> => { calls.push(args); return JSON.parse('[]') } })
    vi.spyOn(service, 'inspect').mockResolvedValue(repository)
    const result = await service.inspectGitHubDelivery('/repo')
    expect(result.errors).toEqual([])
    expect(result.message).toContain('尚无 PR')
    expect(calls[0]).toContain('--head')
    expect(calls[0]).toContain('fix/login')
    expect(calls[1]).toContain('--branch')
  })
})
