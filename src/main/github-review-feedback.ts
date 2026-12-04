import type { GitHubReviewComment, GitHubReviewFeedback } from '../shared/contracts'

type Query = <T>(args: string[]) => Promise<T>
interface NodeComment { id: string; body: string; url: string; updatedAt: string; author?: { login: string } }
interface Review extends Omit<NodeComment, 'updatedAt'> { state: string; submittedAt: string; commit?: { oid: string } }
interface ReviewData {
  data?: { repository?: { pullRequest?: {
    headRepository?: { nameWithOwner: string }
    reviews: { nodes: Review[]; pageInfo: { hasPreviousPage: boolean } }
    reviewThreads: { pageInfo: { hasNextPage: boolean }; nodes: Array<{
      id: string; isResolved: boolean; isOutdated: boolean; path: string; line?: number
      comments: { nodes: NodeComment[]; pageInfo: { hasNextPage: boolean } }
    }> }
  } } }
  errors?: unknown[]
}

const query = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
  headRepository{nameWithOwner}
  reviews(last:100){pageInfo{hasPreviousPage} nodes{id state body url submittedAt author{login} commit{oid}}}
  reviewThreads(first:100){pageInfo{hasNextPage} nodes{id isResolved isOutdated path line comments(first:30){pageInfo{hasNextPage} nodes{id body url updatedAt author{login}}}}}
}}}`

export async function readReviewFeedback(repository: string, number: number, read: Query) {
  const [owner, name] = repository.split('/')
  const response = await read<ReviewData>(['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`])
  const pr = response.data?.repository?.pullRequest
  if (response.errors?.length || !pr?.reviewThreads || !pr.reviews) throw new Error('无法读取完整 PR 评审意见')
  if (pr.reviewThreads.pageInfo.hasNextPage || pr.reviews.pageInfo.hasPreviousPage || pr.reviewThreads.nodes.some(thread => thread.comments.pageInfo.hasNextPage)) {
    throw new Error('PR 评审意见超出单次读取范围，请在 GitHub 检查完整讨论')
  }
  const latest = new Map<string, GitHubReviewFeedback>()
  for (const review of pr.reviews.nodes) {
    if (!['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(review.state)) continue
    const author = review.author?.login ?? 'deleted-user'
    if (!latest.has(author) || latest.get(author)!.submittedAt < review.submittedAt) latest.set(author, {
      id: review.id, state: review.state, body: review.body.slice(0, 6000), url: review.url, author,
      submittedAt: review.submittedAt, commit: review.commit?.oid
    })
  }
  const comments: GitHubReviewComment[] = []
  for (const thread of pr.reviewThreads.nodes) {
    if (thread.isResolved || thread.isOutdated || !thread.comments.nodes.length) continue
    const first = thread.comments.nodes[0]
    comments.push({ id: thread.id, body: [first, ...thread.comments.nodes.slice(1).slice(-2)].map(comment => `${comment.author?.login ?? 'deleted-user'}: ${comment.body}`).join('\n\n').slice(0,6000),
      url: first.url, author: first.author?.login ?? 'deleted-user', path: thread.path, line: thread.line,
      updatedAt: thread.comments.nodes.map(comment => comment.updatedAt).sort().at(-1)!, outdated: false })
  }
  return { headRepository: pr.headRepository?.nameWithOwner, reviews: [...latest.values()], comments }
}
