import { useEffect, useRef, useState } from 'react'
import { ExternalLink, GitPullRequest, Play, Square, X } from 'lucide-react'
import type { GitHubDeliveryStatus, GitHubFollowup, GitHubFollowupStatus, PullRequestPlan, PullRequestResult, RepositoryInspection } from '../../shared/contracts'
import { cycleDialogFocus } from './dialog-focus'
import './github-followup.css'

const labels: Record<GitHubFollowupStatus, string> = { watching: '正在监视', repairing: '修复中', awaiting_delivery: '等待本地交付', awaiting_push: '等待确认推送', waiting_ci: '等待 CI／评审', passed: '当前检查通过', paused: '已暂停', blocked: '需要处理', stopped: '已停止' }

export function GitHubFollowupPanel({ repository, delivery, busy, onOpenRun, onOpenRemote, onRefresh }: {
  repository: RepositoryInspection; delivery: GitHubDeliveryStatus; busy: boolean; onOpenRun?: (id: string) => void; onOpenRemote: (url: string) => void; onRefresh: () => void
}) {
  const [watch, setWatch] = useState<GitHubFollowup | null>(null)
  const [attempts, setAttempts] = useState(3)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [compose, setCompose] = useState(false)
  useEffect(() => {
    if (!window.foreman.getGitHubFollowup) return
    let disposed = false
    const refresh = async () => {
      try { const next = await window.foreman.getGitHubFollowup(repository.workspace); if (!disposed) { setWatch(next); if (next) setAttempts(next.maxAttempts) } }
      catch (value) { if (!disposed) setError(String(value instanceof Error ? value.message : value)) }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 3000)
    return () => { disposed = true; window.clearInterval(timer) }
  }, [repository.workspace])
  if (!window.foreman.getGitHubFollowup || repository.provider !== 'github') return null
  const command = async () => {
    if (pending || busy) return
    setPending(true); setError('')
    try { setWatch(watch?.enabled ? await window.foreman.stopGitHubFollowup(repository.workspace) : await window.foreman.startGitHubFollowup(repository.workspace, attempts)) }
    catch (value) { setError(value instanceof Error ? value.message : String(value)) }
    finally { setPending(false) }
  }
  const unavailable = !delivery.authenticated || !!delivery.errors?.length || repository.detached
  return <section className="github-followup" aria-label="PR 与 CI 自动跟进">
    <header><span><GitPullRequest size={16} /><b>自动跟进 PR／CI</b></span><strong>{watch ? labels[watch.status] : '未开启'}</strong></header>
    <p>{watch?.message || '持续检查当前仓库和分支，发现新失败或未解决评审意见后创建修复任务，沿用当前审批设置。'}</p>
    <div className="github-followup-actions">
      <label>修复上限<select aria-label="自动修复轮次上限" value={attempts} disabled={pending || !!watch?.enabled} onChange={event => setAttempts(Number(event.target.value))}>{[1,2,3,4,5].map(value => <option value={value} key={value}>{value} 轮</option>)}</select></label>
      {watch && <span>本次已创建 {watch.attempts}／{watch.maxAttempts} 轮</span>}
      <button type="button" className="quiet-button" disabled={pending || busy || (!watch?.enabled && unavailable)} onClick={() => void command()}>{watch?.enabled ? <Square size={13} /> : <Play size={13} />}{pending ? '正在处理…' : watch?.enabled ? '停止自动跟进' : '开启自动修复'}</button>
      {watch?.runId && onOpenRun && <button className="quiet-button" onClick={() => onOpenRun(watch.runId!)}>打开修复任务</button>}
    </div>
    <small>每 30 秒检查一次，关闭此面板后继续。推送与创建 PR 需确认；停止跟进会保留当前任务。无未交付任务时，重新开启将重计轮次。</small>
    {!!delivery.pullRequest?.comments?.length && <details className="github-review-feedback"><summary>未解决评审讨论 · {delivery.pullRequest.comments.length}</summary>{delivery.pullRequest.comments.slice(0, 12).map(comment => <article key={comment.id}><button onClick={() => onOpenRemote(comment.url)}><b>{comment.path}{comment.line ? `:${comment.line}` : ''}</b><ExternalLink size={12} /></button><p>{comment.body.slice(0, 700)}</p></article>)}</details>}
    {!delivery.pullRequest && <div className="github-pr-entry"><span>分支推送后，可预览标题、说明和目标，再创建草稿 PR。</span><button className="quiet-button" disabled={pending || busy || unavailable} onClick={() => setCompose(true)}><GitPullRequest size={13} />创建草稿 PR</button></div>}
    {error && <p className="github-followup-error" role="alert">{error}</p>}
    {compose && <PullRequestDialog repository={repository} onClose={() => setCompose(false)} onOpen={onOpenRemote} onCreated={onRefresh} />}
  </section>
}

function PullRequestDialog({ repository, onClose, onOpen, onCreated }: { repository: RepositoryInspection; onClose: () => void; onOpen: (url: string) => void; onCreated: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [base, setBase] = useState(repository.defaultBranch ?? '')
  const [plan, setPlan] = useState<PullRequestPlan | null>(null)
  const [confirmation, setConfirmation] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<PullRequestResult | null>(null)
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); return () => dialog?.close() }, [])
  const preview = async () => {
    setPending(true); setError(''); setPlan(null); setConfirmation('')
    try { setPlan(await window.foreman.previewPullRequest({ workspace: repository.workspace, title, body, baseBranch: base })) }
    catch (value) { setError(value instanceof Error ? value.message : String(value)) }
    finally { setPending(false) }
  }
  const create = async () => {
    if (!plan || pending || confirmation !== plan.confirmationPhrase) return
    setPending(true); setError('')
    try { setResult(await window.foreman.createPullRequest(plan.id, confirmation)); onCreated() }
    catch (value) { setError(value instanceof Error ? value.message : String(value)); setPlan(null); setConfirmation('') }
    finally { setPending(false) }
  }
  const edit = () => { setPlan(null); setConfirmation('') }
  return <dialog ref={ref} className="pr-compose-dialog" aria-label="创建草稿 PR" onKeyDown={cycleDialogFocus} onCancel={event => { event.preventDefault(); if (!pending) onClose() }}>
    <header><span><GitPullRequest size={18} /><b>创建草稿 PR</b></span><button aria-label="关闭 PR 编辑" className="quiet-button" disabled={pending} onClick={onClose}><X size={16} /></button></header>
    <div className="pr-compose-content">
      {result ? <div role="status"><b>{result.existing ? '已找到现有 PR' : '草稿 PR 已创建'}</b><p>#{result.number}</p><button className="quiet-button" onClick={() => onOpen(result.url)}><ExternalLink size={13} />打开 PR</button></div> : <>
        <p>来源：{repository.remoteWebUrl} · {repository.branch}。本次仅创建草稿 PR。</p>
        <label>PR 标题<input autoFocus aria-label="PR 标题" maxLength={160} value={title} disabled={pending} onChange={event => { setTitle(event.target.value); edit() }} /></label>
        <label>PR 说明<textarea aria-label="PR 说明" maxLength={20000} rows={6} value={body} disabled={pending} onChange={event => { setBody(event.target.value); edit() }} placeholder="说明修改内容和实际验证结果…" /></label>
        <label>目标分支<input aria-label="PR 目标分支" value={base} disabled={pending} placeholder="留空读取仓库默认分支" onChange={event => { setBase(event.target.value); edit() }} /></label>
        {plan && <section className="pr-plan" aria-label="PR 创建预览"><b>{plan.repository}</b><p>{plan.headBranch} → {plan.baseBranch}</p><code>HEAD {plan.headCommit}</code><p>将创建草稿 PR，标题与说明使用上方内容。预览有效期为 5 分钟。</p>
          {plan.blockers.length ? <ul role="alert">{plan.blockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ul> : <label>输入「{plan.confirmationPhrase}」确认<input aria-label="确认创建 PR" value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={pending} autoComplete="off" /></label>}
        </section>}
      </>}
      {error && <p className="github-followup-error" role="alert">{error}</p>}
    </div>
    <footer><button className="quiet-button" onClick={onClose} disabled={pending}>关闭</button>{!result && <><button className="quiet-button" disabled={pending || !title.trim()} onClick={() => void preview()}>{pending ? '正在处理…' : '预览 PR'}</button><button className="primary" disabled={pending || !plan || !!plan.blockers.length || confirmation !== plan.confirmationPhrase} onClick={() => void create()}>确认创建草稿 PR</button></>}</footer>
  </dialog>
}
