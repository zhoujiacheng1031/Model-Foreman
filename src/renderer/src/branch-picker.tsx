import { useEffect, useRef, useState } from 'react'
import { Check, GitBranch, LoaderCircle, RefreshCw, Search, X } from 'lucide-react'
import type { RepositoryInspection } from '../../shared/contracts'
import { cycleDialogFocus } from './dialog-focus'

export function BranchPicker({ workspace, blockedReason, onRepository, onClose, initialQuery = '' }: { initialQuery?: string; workspace: string; blockedReason?: string; onRepository: (repository: RepositoryInspection) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [repository, setRepository] = useState<RepositoryInspection | null>(null)
  const [query, setQuery] = useState(initialQuery)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; dialog.current?.showModal(); void refresh(); return () => { alive.current = false; dialog.current?.close() } }, [])
  const fail = (value: unknown) => { if (alive.current) setError((value instanceof Error ? value.message : String(value)).replace(/^Error invoking remote method '[^']+': Error:\s*/i, '')) }
  async function refresh() {
    setLoading(true); setError('')
    try { const next = await window.foreman.inspectRepository(workspace); if (alive.current) { setRepository(next); onRepository(next) } }
    catch (value) { fail(value) } finally { if (alive.current) setLoading(false) }
  }
  async function switchTo(branch: string) {
    if (!repository?.fullHead || !repository.branch || busy) return
    setBusy(true); setError('')
    try {
      const next = await window.foreman.switchRepositoryBranch({ workspace, branch, expectedHead: repository.fullHead, expectedBranch: repository.branch })
      if (alive.current) { setRepository(next); onRepository(next); onClose() }
    } catch (value) { fail(value) } finally { if (alive.current) setBusy(false) }
  }
  const reason = !repository ? '' : !repository.connected || !repository.hasCommits ? '此项目尚无 Git 提交，建立首个提交后即可管理分支。' : !repository.clean ? '项目存在未提交改动，请先提交或保存改动后再切换分支。' : blockedReason
  const branches = repository?.branches.filter(branch => branch.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())) ?? []
  return <dialog ref={dialog} className="branch-picker" aria-label="项目分支" onKeyDown={cycleDialogFocus} onCancel={event => { event.preventDefault(); if (!busy) onClose() }} onClick={event => { if (event.target === event.currentTarget && !busy) onClose() }}>
    <header><div><GitBranch size={19} /><span><b>项目分支</b><small title={workspace}>{workspace.split(/[\\/]/).filter(Boolean).at(-1)}</small></span></div><button className="quiet-button" disabled={busy} onClick={onClose} aria-label="关闭分支选择"><X size={17} /></button></header>
    <div className="branch-current"><span>当前分支</span><b>{repository?.branch ?? '正在读取…'}</b><button className="quiet-button" aria-label="刷新分支列表" disabled={busy || loading} onClick={() => void refresh()}><RefreshCw size={14} className={loading ? 'spin' : ''} /></button></div>
    <label className="branch-search"><Search size={15} /><input autoFocus aria-label="搜索本地分支" placeholder="搜索本地分支…" value={query} onChange={event => setQuery(event.target.value)} /></label>
    {error && <p className="branch-error" role="alert">{error}</p>}{reason && <p className="branch-note" role="status">{reason}</p>}
    <nav aria-label="本地分支">{loading ? <p role="status"><LoaderCircle size={15} className="spin" />正在读取分支…</p> : branches.length ? branches.map(branch => <button key={branch.name} disabled={busy || branch.current || !!reason || !window.foreman.switchRepositoryBranch} aria-current={branch.current ? 'true' : undefined} aria-label={branch.current ? `当前分支 ${branch.name}` : `切换到分支 ${branch.name}`} onClick={() => void switchTo(branch.name)}><GitBranch size={15} /><span><b>{branch.name}</b><small>{branch.upstream || '本地分支'}</small></span>{branch.current ? <Check size={16} /> : <small>{busy ? '切换中…' : '切换'}</small>}</button>) : <p>{query ? '没有匹配的本地分支' : '暂无本地分支'}</p>}</nav>
    <footer>切换当前项目分支，后续新任务将从该分支开始。</footer>
  </dialog>
}
