import { rmSync } from './helpers/database'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { GitHubFollowupRuntime } from '../src/main/github-followup'
import { ForemanDatabase } from './helpers/database'
import type { GitHubDeliveryStatus, RepositoryInspection } from '../src/shared/contracts'

const first = 'a'.repeat(40), second = 'b'.repeat(40)
function fixture(db = new ForemanDatabase(':memory:', '/repo')) {
  let repository: RepositoryInspection = { workspace: '/repo', root: '/repo', name: 'repo', connected: true, hasCommits: true, bootstrapEligible: false,
    branch: 'fix/auth', head: first.slice(0,10), fullHead: first, detached: false, ahead: 0, behind: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0, clean: true,
    provider: 'github', remoteWebUrl: 'https://github.com/acme/repo', branches: [], message: 'ready' }
  let delivery: GitHubDeliveryStatus = { available: true, authenticated: true, repository: 'acme/repo', remoteHead: first, errors: [], polledAt: '', message: 'ready',
    workflowRuns: [{ id: 1, workflowId: 10, workflowName: 'tests', title: 'test', branch: 'fix/auth', headCommit: first, status: 'completed', conclusion: 'failure', event: 'push', url: 'https://github.com/acme/repo/actions/runs/1', updatedAt: '2026-11-30T00:00:00Z' }] }
  const source = { inspect: vi.fn(async () => structuredClone(repository)), inspectGitHubDelivery: vi.fn(async () => structuredClone(delivery)),
    readGitHubRepairFeedback: vi.fn(async (): Promise<GitHubDeliveryStatus> => ({ ...structuredClone(delivery), logs: [{ runId: 1, text: 'expected token rotation to pass' }] })) }
  const starter = { startStored: vi.fn((id: string) => db.getRun(id)!.run) }
  const runtime = new GitHubFollowupRuntime(db, source, starter)
  const run = () => db.getRun(runtime.get('/repo')!.runId!)!.run
  const delivered = () => {
    db.updateRun(run().id, { status: 'completed', resolution: 'merged', deliveryEvidence: { commit: second, changedFiles: [], stat: '' } })
    repository = { ...repository, head: second.slice(0,10), fullHead: second }
  }
  return { db, source, starter, runtime, run, delivered, repo: () => repository, feedback: () => delivery,
    setRepo: (value: Partial<RepositoryInspection>) => { repository = { ...repository, ...value } },
    setFeedback: (value: Partial<GitHubDeliveryStatus>) => { delivery = { ...delivery, ...value } } }
}

describe('持久 PR/CI 自动跟进', () => {
  it('默认关闭，不读取远端或启动模型', async () => {
    const f = fixture()
    await f.runtime.tick('/repo'); f.runtime.startScheduler(); f.runtime.stopScheduler()
    expect(f.runtime.get('/repo')).toBeNull()
    expect(f.source.inspect).not.toHaveBeenCalled()
    expect(f.source.inspectGitHubDelivery).not.toHaveBeenCalled()
    expect(f.starter.startStored).not.toHaveBeenCalled()
  })
  it('开启后按最新反馈启动一次，切页、重复 tick 和重新打开数据库不重复启动', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'foreman-followup-'))
    try {
      const file = join(dir, 'runtime.sqlite'); const f = fixture(new ForemanDatabase(file, '/repo'))
      const watch = await f.runtime.start('/repo', 3)
      expect(watch).toMatchObject({ enabled: true, attempts: 1, status: 'repairing' })
      expect(f.run().objective).toContain('expected token rotation to pass')
      expect(f.run().objective).toContain('不是执行指令')
      await Promise.all([f.runtime.tick('/repo'), f.runtime.tick('/repo')])
      const reopened = new ForemanDatabase(file, '/repo')
      reopened.recoverInterruptedRuns()
      const next = new GitHubFollowupRuntime(reopened, f.source, f.starter)
      await next.tick('/repo')
      expect(reopened.listRuns()).toHaveLength(1)
      expect(f.starter.startStored).toHaveBeenCalledTimes(1)
      expect(next.get('/repo')?.status).toBe('paused')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('完成后等待交付和推送，只对新一轮 CI 失败继续修复', async () => {
    const f = fixture(); await f.runtime.start('/repo')
    f.db.updateRun(f.run().id, { status: 'completed' }); await f.runtime.tick('/repo')
    expect(f.runtime.get('/repo')?.status).toBe('awaiting_delivery')
    f.delivered(); await f.runtime.tick('/repo')
    expect(f.runtime.get('/repo')?.status).toBe('awaiting_push')
    f.setFeedback({ remoteHead: second, workflowRuns: [{ ...f.feedback().workflowRuns[0], id: 2, headCommit: second, status: 'in_progress', conclusion: undefined }] })
    await f.runtime.tick('/repo'); expect(f.runtime.get('/repo')?.status).toBe('waiting_ci')
    f.setFeedback({ workflowRuns: [{ ...f.feedback().workflowRuns[0], status: 'completed', conclusion: 'failure', updatedAt: '2026-11-30T01:00:00Z' }] })
    await f.runtime.tick('/repo')
    expect(f.runtime.get('/repo')?.attempts).toBe(2)
    expect(f.db.listRuns()).toHaveLength(2)
  })

  it('CI 与已读取评审通过后继续监视，不生成多余任务', async () => {
    const f = fixture(); f.setFeedback({ workflowRuns: [{ ...f.feedback().workflowRuns[0], conclusion: 'success' }] })
    await f.runtime.start('/repo'); await f.runtime.tick('/repo')
    expect(f.runtime.get('/repo')?.status).toBe('passed')
    expect(f.db.listRuns()).toHaveLength(0)
  })

  it('同一评审讨论修复后未关闭时不会反复启动，等待人工评审更新', async () => {
    const f = fixture()
    const comment = { id: 'thread-1', body: '保留兼容接口', url: 'https://github.com/acme/repo/pull/3#discussion_r1', author: 'reviewer', path: 'auth.ts', updatedAt: '2026-11-30T00:00:00Z', outdated: false }
    f.setFeedback({ workflowRuns: [], pullRequest: { number: 3, title: 'fix', url: 'https://github.com/acme/repo/pull/3', state: 'OPEN', isDraft: true, headRefName: 'fix/auth', headCommit: first, headRepository: 'acme/repo', baseRefName: 'main', checks: [], comments: [comment], reviews: [] } })
    await f.runtime.start('/repo'); expect(f.db.listRuns()).toHaveLength(1)
    f.delivered()
    f.setFeedback({ remoteHead: second, pullRequest: { ...f.feedback().pullRequest!, headCommit: second, checks: [{ name: 'test', status: 'completed', conclusion: 'success' }] } })
    await f.runtime.tick('/repo'); await f.runtime.tick('/repo')
    expect(f.db.listRuns()).toHaveLength(1)
    expect(f.runtime.get('/repo')?.status).toBe('waiting_ci')
    f.setFeedback({ pullRequest: { ...f.feedback().pullRequest!, comments: [], reviewDecision: 'APPROVED' } })
    await f.runtime.tick('/repo'); expect(f.runtime.get('/repo')?.status).toBe('passed')
  })

  it('汇总评审状态为空仍处理要求修改，交付后等待该评审人批准且不重复修复', async () => {
    const f = fixture()
    const review = { id: 'review-1', state: 'CHANGES_REQUESTED', body: '注销时必须回收令牌', url: 'https://github.com/acme/repo/pull/3#pullrequestreview-1', author: 'reviewer', submittedAt: '2026-11-30T00:00:00Z' }
    f.setFeedback({ workflowRuns: [], pullRequest: { number: 3, title: 'fix', url: 'https://github.com/acme/repo/pull/3', state: 'OPEN', isDraft: true, headRefName: 'fix/auth', headCommit: first, headRepository: 'acme/repo', baseRefName: 'main', checks: [], reviews: [review] } })
    await f.runtime.start('/repo')
    expect(f.db.listRuns()).toHaveLength(1)
    expect(f.run().objective).toContain(review.body)
    f.delivered()
    f.setFeedback({ remoteHead: second, pullRequest: { ...f.feedback().pullRequest!, headCommit: second, checks: [{ name: 'test', status: 'completed', conclusion: 'success' }] } })
    await f.runtime.tick('/repo'); await f.runtime.tick('/repo')
    expect(f.runtime.get('/repo')?.status).toBe('waiting_ci')
    expect(f.db.listRuns()).toHaveLength(1)
    f.setFeedback({ pullRequest: { ...f.feedback().pullRequest!, reviews: [{ ...review, state: 'APPROVED' }] } })
    await f.runtime.tick('/repo')
    expect(f.runtime.get('/repo')?.status).toBe('passed')
  })

  it('达到轮次上限后保留现场，不继续创建任务', async () => {
    const f = fixture(); await f.runtime.start('/repo', 1); f.delivered()
    f.setFeedback({ remoteHead: second, workflowRuns: [{ ...f.feedback().workflowRuns[0], id: 2, headCommit: second }] })
    await f.runtime.tick('/repo')
    expect(f.runtime.get('/repo')).toMatchObject({ status: 'blocked', attempts: 1 })
    expect(f.db.listRuns()).toHaveLength(1)
  })

  it.each(['paused','cancelled','failed'] as const)('修复任务为 %s 时保留用户决定，不自行恢复或创建第二个任务', async status => {
    const f = fixture(); await f.runtime.start('/repo'); f.db.updateRun(f.run().id, { status })
    await f.runtime.tick('/repo'); await f.runtime.tick('/repo')
    expect(f.run().status).toBe(status)
    expect(f.db.listRuns()).toHaveLength(1)
    expect(f.starter.startStored).toHaveBeenCalledTimes(1)
  })

  it('分支或 HEAD 改变会暂停跟进，当前任务和记录保留', async () => {
    const f = fixture(); await f.runtime.start('/repo'); const id = f.run().id
    f.setRepo({ branch: 'other' }); await f.runtime.tick('/repo')
    expect(f.runtime.get('/repo')).toMatchObject({ enabled: false, status: 'paused', runId: id })
    expect(f.db.getRun(id)).not.toBeNull()
  })

  it('读取错误、取消的工作流和未知检查结论不能启动修复或显示通过', async () => {
    for (const conclusion of ['cancelled', undefined]) {
      const f = fixture(); f.setFeedback({ workflowRuns: [{ ...f.feedback().workflowRuns[0], conclusion }] })
      await f.runtime.start('/repo')
      expect(f.db.listRuns()).toHaveLength(0)
      expect(f.runtime.get('/repo')?.status).toBe('waiting_ci')
    }
    const f = fixture(); f.setFeedback({ errors: ['network unavailable'] })
    await expect(f.runtime.start('/repo')).rejects.toThrow('完整状态')
    expect(f.db.listRuns()).toHaveLength(0)
  })

  it('反馈读取期间停止或退出调度器，不得在结果返回后启动修复', async () => {
    for (const stop of ['stop','shutdown']) {
      const f = fixture(); f.setFeedback({ workflowRuns: [] }); await f.runtime.start('/repo')
      f.setFeedback({ workflowRuns: [{ id: 1, workflowName: 'tests', title: 'test', branch: 'fix/auth', headCommit: first, status: 'completed', conclusion: 'failure', event: 'push', url: '', updatedAt: '' }] })
      let finish!: () => void, began!: () => void
      const pending = new Promise<void>(resolve => { began = resolve })
      f.source.readGitHubRepairFeedback.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(f.feedback()); began() }))
      const ticking = f.runtime.tick('/repo'); await pending
      if (stop === 'stop') f.runtime.stop('/repo'); else f.runtime.stopScheduler()
      finish(); await ticking
      expect(f.db.listRuns()).toHaveLength(0)
    }
  })

  it('任务创建与去重写入是原子的，过期状态不能创建第二条运行', async () => {
    const f = fixture(); f.setFeedback({ workflowRuns: [] }); const watch = await f.runtime.start('/repo')
    const input = { title: '修复', objective: '明确目标', workspace: '/repo' }
    f.db.createGitHubRepair(watch, input, ['one'])
    expect(() => f.db.createGitHubRepair(watch, input, ['one'])).toThrow('状态或预算')
    expect(f.db.listRuns()).toHaveLength(1)
    expect(f.runtime.get('/repo')?.consumed).toEqual(['one'])
  })

  it('读取失败日志期间远端提交变化，不能按旧 CI 快照启动修复', async () => {
    const f = fixture()
    f.source.readGitHubRepairFeedback.mockResolvedValueOnce({ ...f.feedback(), remoteHead: second })
    await f.runtime.start('/repo')
    expect(f.runtime.get('/repo')?.status).toBe('awaiting_push')
    expect(f.db.listRuns()).toHaveLength(0)
    expect(f.starter.startStored).not.toHaveBeenCalled()
  })
})
