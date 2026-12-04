import { describe, expect, it } from 'vitest'
import { readReviewFeedback } from '../src/main/github-review-feedback'
import { isGitHubNavigationUrl } from '../src/shared/github-feedback'

const review = (state: string, submittedAt: string) => ({ id: state, state, body: '修改要求', url: 'https://github.com/acme/repo/pull/1', submittedAt, author: { login: 'reviewer' }, commit: { oid: 'a'.repeat(40) } })
const comment = { id: 'c1', body: '请修复注销', url: 'https://github.com/acme/repo/pull/1#discussion_r1', updatedAt: '2026-11-30T00:00:00Z', author: { login: 'reviewer' } }
const thread = (patch = {}) => ({ id: 't1', isResolved: false, isOutdated: false, path: 'auth.ts', line: 12, comments: { nodes: [comment], pageInfo: { hasNextPage: false } }, ...patch })
const response = (reviews = [review('CHANGES_REQUESTED','1')], threads = [thread()]) => ({ data: { repository: { pullRequest: { headRepository: { nameWithOwner: 'acme/repo' }, reviews: { nodes: reviews, pageInfo: { hasPreviousPage: false } }, reviewThreads: { nodes: threads, pageInfo: { hasNextPage: false } } } } } })

describe('GitHub 未解决评审读取', () => {
  it('只带入未解决且未过期的讨论，后续普通评论不清除修改请求', async () => {
    const value = response([review('CHANGES_REQUESTED','1'), review('COMMENTED','2')], [thread(),thread({ id: 'resolved', isResolved: true }),thread({ id: 'outdated', isOutdated: true })])
    const result = await readReviewFeedback('acme/repo', 1, async () => JSON.parse(JSON.stringify(value)))
    expect(result.headRepository).toBe('acme/repo')
    expect(result.comments).toHaveLength(1)
    expect(result.comments[0]).toMatchObject({ path: 'auth.ts', line: 12, body: 'reviewer: 请修复注销' })
    expect(result.reviews[0].state).toBe('CHANGES_REQUESTED')
  })

  it('同一评审者后续批准覆盖旧修改请求', async () => {
    const value = response([review('CHANGES_REQUESTED','1'),review('APPROVED','2')])
    const result = await readReviewFeedback('acme/repo', 1, async () => JSON.parse(JSON.stringify(value)))
    expect(result.reviews).toHaveLength(1)
    expect(result.reviews[0].state).toBe('APPROVED')
  })

  it('截断或不完整响应不能伪装成完整评审', async () => {
    const value = response(); value.data.repository.pullRequest.reviewThreads.pageInfo.hasNextPage = true
    await expect(readReviewFeedback('acme/repo', 1, async () => JSON.parse(JSON.stringify(value)))).rejects.toThrow('完整讨论')
    await expect(readReviewFeedback('acme/repo', 1, async () => JSON.parse('{}'))).rejects.toThrow('完整 PR')
  })

  it('允许讨论定位链接，拒绝非 GitHub、凭据或可执行协议', () => {
    expect(isGitHubNavigationUrl(comment.url)).toBe(true)
    expect(isGitHubNavigationUrl('https://github.com/acme/repo/actions/runs/1?check_suite_focus=true')).toBe(true)
    for (const value of ['javascript:alert(1)','https://github.com.evil.test/acme/repo','https://user:secret@github.com/acme/repo']) expect(isGitHubNavigationUrl(value)).toBe(false)
  })
})
