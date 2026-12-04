import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { PullRequestInput, PullRequestPlan, PullRequestResult, RepositoryInspection } from '../shared/contracts'
import { sameCommit } from '../shared/github-feedback'
import type { GitHubCommands } from './repository'

const exec = promisify(execFile)
interface Existing { number: number; url: string; headRefOid: string; baseRefName: string }

export class PullRequestService {
  private readonly plans = new Map<string, PullRequestPlan>()
  private readonly creating = new Set<string>()
  constructor(private readonly inspect: (workspace: string) => Promise<RepositoryInspection>, private readonly github: GitHubCommands) {}

  async preview(input: PullRequestInput): Promise<PullRequestPlan> {
    if (!input.title.trim() || input.title.length > 160 || input.body.length > 20000) throw new Error('请填写 1–160 字的 PR 标题，说明不能超过 20000 字')
    const repository = await this.inspect(input.workspace)
    const slug = this.slug(repository)
    const base = input.baseBranch.trim() || repository.defaultBranch || (await this.github.json<{ default_branch: string }>(['api', `repos/${slug}`])).default_branch
    await exec('git', ['check-ref-format', '--branch', base]).catch(() => { throw new Error('PR 目标分支名称无效') })
    const blockers: string[] = []
    if (!(await this.github.version()) || !(await this.github.authenticated())) blockers.push('请先安装并登录 GitHub CLI')
    if (!this.github.text) blockers.push('当前连接不支持创建 PR')
    if (repository.detached || !repository.branch || !repository.head) blockers.push('请选择有提交的本地分支')
    if (!repository.clean) blockers.push('请先处理源项目未提交的改动')
    if (base === repository.branch) blockers.push('PR 来源和目标不能是同一个分支')
    if (!blockers.length) {
      const [head, , existing] = await Promise.all([this.remoteHead(slug, repository.branch!), this.remoteHead(slug, base), this.existing(slug, repository.branch!)])
      if (!sameCommit(head, repository.fullHead ?? repository.head)) blockers.push('远端分支尚未包含当前 HEAD，请先预览并确认推送')
      if (existing) blockers.push(`当前分支已有 PR #${existing.number}，请打开现有 PR`)
    }
    const plan: PullRequestPlan = { ...input, title: input.title.trim(), baseBranch: base, id: randomUUID(), repository: slug,
      headBranch: repository.branch ?? '', headCommit: repository.fullHead ?? repository.head ?? '', blockers,
      confirmationPhrase: `创建 ${repository.branch ?? ''} 的草稿 PR`, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() }
    for (const [id, value] of this.plans) if (Date.parse(value.expiresAt) < Date.now()) this.plans.delete(id)
    this.plans.set(plan.id, plan)
    return plan
  }

  async create(id: string, confirmation: string): Promise<PullRequestResult> {
    const plan = this.plans.get(id)
    if (!plan || Date.parse(plan.expiresAt) <= Date.now()) throw new Error('PR 预览已失效，请重新预览')
    if (confirmation !== plan.confirmationPhrase) throw new Error('确认文字与 PR 预览不一致')
    if (plan.blockers.length) throw new Error(plan.blockers.join('；'))
    const key = `${plan.repository}:${plan.headBranch}`
    if (this.creating.has(key)) throw new Error('该分支正在创建 PR，请等待结果后刷新')
    this.creating.add(key)
    this.plans.delete(id)
    try { return await this.execute(plan) } finally { this.creating.delete(key) }
  }

  private async execute(plan: PullRequestPlan): Promise<PullRequestResult> {
    const repository = await this.inspect(plan.workspace)
    if (this.slug(repository) !== plan.repository || repository.branch !== plan.headBranch || !sameCommit(repository.fullHead ?? repository.head, plan.headCommit) || !repository.clean) throw new Error('本地仓库或 HEAD 已变化，请重新预览 PR')
    const [head, existing] = await Promise.all([this.remoteHead(plan.repository, plan.headBranch), this.existing(plan.repository, plan.headBranch)])
    if (!sameCommit(head, plan.headCommit)) throw new Error('远端分支已变化，请重新检查并预览 PR')
    if (existing) {
      if (!sameCommit(existing.headRefOid, plan.headCommit) || existing.baseRefName !== plan.baseBranch) throw new Error('已有 PR 与本次预览不一致，请重新检查')
      return { url: this.validUrl(existing.url, plan.repository), number: existing.number, existing: true }
    }
    const temporary = await mkdtemp(join(tmpdir(), 'foreman-pr-'))
    try {
      const bodyFile = join(temporary, 'body.md')
      await writeFile(bodyFile, plan.body, { encoding: 'utf8', mode: 0o600 })
      const output = await this.github.text!(['pr', 'create', '--repo', plan.repository, '--head', plan.headBranch, '--base', plan.baseBranch,
        '--title', plan.title, '--body-file', bodyFile, '--draft'])
      const url = this.validUrl(output.trim(), plan.repository)
      return { url, number: Number(new URL(url).pathname.split('/').at(-1)), existing: false }
    } catch { throw new Error('PR 创建结果尚未确认，请刷新远端 PR 状态后重新预览；不会自动重复提交。') }
    finally { await rm(temporary, { recursive: true, force: true }) }
  }

  private slug(repository: RepositoryInspection) {
    const match = repository.remoteWebUrl?.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/)
    if (!repository.connected || !match) throw new Error('请先连接有效的 GitHub 仓库')
    return match[1]
  }
  private async remoteHead(repository: string, branch: string) {
    const value = await this.github.json<{ object?: { sha: string } }>(['api', `repos/${repository}/git/ref/heads/${encodeURIComponent(branch)}`])
    if (!value.object?.sha) throw new Error('无法确认远端分支，请先推送并检查访问权限')
    return value.object.sha
  }
  private async existing(repository: string, branch: string) {
    const values = await this.github.json<Existing[]>(['pr', 'list', '--repo', repository, '--head', branch, '--state', 'open', '--limit', '1', '--json', 'number,url,headRefOid,baseRefName'])
    if (!Array.isArray(values)) throw new Error('无法确认现有 PR 状态')
    return values[0]
  }
  private validUrl(value: string, repository: string) {
    const url = new URL(value)
    const number = url.pathname.split('/').at(-1) ?? ''
    if (url.origin !== 'https://github.com' || !/^\d+$/.test(number) || url.pathname !== `/${repository}/pull/${number}` || url.search || url.hash) throw new Error('PR 地址不匹配')
    return url.href
  }
}
