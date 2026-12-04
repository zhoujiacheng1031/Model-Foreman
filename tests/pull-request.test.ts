import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { PullRequestService } from '../src/main/pull-request'
import type { RepositoryInspection } from '../src/shared/contracts'

const head = 'a'.repeat(40)
function fixture() {
  let repository: RepositoryInspection = { workspace: '/repo', root: '/repo', name: 'repo', connected: true, hasCommits: true, bootstrapEligible: false,
    branch: 'fix/auth', head: head.slice(0,10), fullHead: head, defaultBranch: 'main', detached: false, ahead: 0, behind: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0, clean: true,
    provider: 'github', remoteWebUrl: 'https://github.com/acme/repo', branches: [], message: 'ready' }
  let remote = head
  let existing: unknown[] = []
  let bodyFile = '', submittedBody = ''
  const client = { version: async () => 'test', authenticated: async () => true,
    json: async <T>(args: string[]): Promise<T> => JSON.parse(JSON.stringify(args[0] === 'pr' ? existing : { object: { sha: args[1].endsWith('main') ? 'b'.repeat(40) : remote } })),
    text: vi.fn(async (args: string[]) => { bodyFile = args[args.indexOf('--body-file') + 1]; submittedBody = readFileSync(bodyFile, 'utf8'); return 'https://github.com/acme/repo/pull/42' }) }
  const service = new PullRequestService(async () => structuredClone(repository), client)
  const input = { workspace: '/repo', title: '修复登录状态', body: '第一行\n\n`literal` ${value}\n验证通过。', baseBranch: 'main' }
  return { service, client, input, setRepo: (patch: Partial<RepositoryInspection>) => { repository = { ...repository, ...patch } }, setRemote: (value: string) => { remote = value },
    setExisting: (value: unknown[]) => { existing = value }, body: () => submittedBody, bodyFile: () => bodyFile }
}

describe('草稿 PR 预览与提交', () => {
  it('预览无远端写入，精确确认后以明确来源、目标及 body-file 创建草稿', async () => {
    const f = fixture(); const plan = await f.service.preview(f.input)
    expect(f.client.text).not.toHaveBeenCalled()
    await expect(f.service.create(plan.id, 'wrong')).rejects.toThrow('确认文字')
    const result = await f.service.create(plan.id, plan.confirmationPhrase)
    expect(result).toEqual({ url: 'https://github.com/acme/repo/pull/42', number: 42, existing: false })
    const args = f.client.text.mock.calls[0][0]
    expect(args).toEqual(expect.arrayContaining(['--head','fix/auth','--base','main','--repo','acme/repo','--draft','--body-file']))
    expect(f.body()).toBe(f.input.body)
    expect(existsSync(f.bodyFile())).toBe(false)
    await expect(f.service.create(plan.id, plan.confirmationPhrase)).rejects.toThrow('预览已失效')
    expect(f.client.text).toHaveBeenCalledTimes(1)
  })

  it.each(['local','remote','branch','dirty'] as const)('%s 状态在预览后变化，拒绝创建', async change => {
    const f = fixture(); const plan = await f.service.preview(f.input)
    if (change === 'local') f.setRepo({ head: 'b'.repeat(10), fullHead: 'b'.repeat(40) })
    if (change === 'remote') f.setRemote('b'.repeat(40))
    if (change === 'branch') f.setRepo({ branch: 'other' })
    if (change === 'dirty') f.setRepo({ clean: false })
    await expect(f.service.create(plan.id, plan.confirmationPhrase)).rejects.toThrow('变化')
    expect(f.client.text).not.toHaveBeenCalled()
  })

  it('未推送、目标相同或已有 PR 会阻止提交', async () => {
    const f = fixture(); f.setRemote('b'.repeat(40))
    const pending = await f.service.preview(f.input)
    expect(pending.blockers.join(' ')).toContain('推送')
    await expect(f.service.create(pending.id, pending.confirmationPhrase)).rejects.toThrow('推送')
    expect((await f.service.preview({ ...f.input, baseBranch: 'fix/auth' })).blockers.join(' ')).toContain('同一个分支')
    f.setRemote(head); f.setExisting([{ number: 41, url: 'https://github.com/acme/repo/pull/41', headRefOid: head, baseRefName: 'main' }])
    expect((await f.service.preview(f.input)).blockers.join(' ')).toContain('已有 PR #41')
    expect(f.client.text).not.toHaveBeenCalled()
  })

  it('预览后已由其他入口创建同一 PR，返回现有记录而不重复写入', async () => {
    const f = fixture(); const plan = await f.service.preview(f.input)
    f.setExisting([{ number: 42, url: 'https://github.com/acme/repo/pull/42', headRefOid: head, baseRefName: 'main' }])
    expect(await f.service.create(plan.id, plan.confirmationPhrase)).toMatchObject({ existing: true, number: 42 })
    expect(f.client.text).not.toHaveBeenCalled()
  })

  it('同分支多个预览不能同时创建 PR', async () => {
    const f = fixture(); const first = await f.service.preview(f.input), second = await f.service.preview(f.input)
    let finish!: () => void, began!: () => void
    const started = new Promise<void>(resolve => { began = resolve })
    f.client.text.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve('https://github.com/acme/repo/pull/42'); began() }))
    const pending = f.service.create(first.id, first.confirmationPhrase)
    try { await expect(f.service.create(second.id, second.confirmationPhrase)).rejects.toThrow('正在创建'); await started }
    finally { finish(); await pending }
    expect(f.client.text).toHaveBeenCalledTimes(1)
  })

  it('超时结果不自动重试，预览过期也不允许提交', async () => {
    const f = fixture(); const plan = await f.service.preview(f.input)
    f.client.text.mockRejectedValueOnce(new Error('network timeout'))
    await expect(f.service.create(plan.id, plan.confirmationPhrase)).rejects.toThrow('刷新远端 PR 状态')
    await expect(f.service.create(plan.id, plan.confirmationPhrase)).rejects.toThrow('预览已失效')
    expect(f.client.text).toHaveBeenCalledTimes(1)
    const expired = await f.service.preview(f.input)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(expired.expiresAt) + 1)
    try { await expect(f.service.create(expired.id, expired.confirmationPhrase)).rejects.toThrow('预览已失效') }
    finally { clock.mockRestore() }
  })
})
