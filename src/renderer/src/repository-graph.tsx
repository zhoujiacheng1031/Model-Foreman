import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ChevronDown, GitBranch, GitCommitHorizontal, RefreshCw, Search } from 'lucide-react'
import type { WorkspaceInspection } from '../../shared/contracts'
import type {
  GitChangedFile,
  GitCommit,
  GitCommitDetails,
  GitHistory,
  GitLocalChanges,
  GitLocalFile,
  GitReference
} from '../../shared/repository-history'
import { buildGitGraph, type GraphRow } from './git-graph'
import { DiffPanel } from './diff-view'

const sectionNames = { staged: '已暂存', unstaged: '未暂存', untracked: '未跟踪', conflict: '冲突' }
const statusNames: Record<string, string> = {
  A: '新增',
  M: '修改',
  D: '删除',
  R: '重命名',
  C: '复制',
  T: '类型变化',
  U: '冲突',
  '?': '新增'
}
const date = (value: string) =>
  Number.isNaN(Date.parse(value))
    ? value
    : new Date(value).toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      })
const errorText = (error: unknown) =>
  error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error:\s*/, '') : String(error)
const fileKey = (file: GitChangedFile) => ('section' in file ? `${file.section}:` : '') + file.path
const short = (hash: string) => hash.slice(0, 8)
function RefLabels({ refs }: { refs: GitReference[] }) {
  return (
    <>
      {refs.map((ref) => (
        <span
          key={ref.fullName}
          className={`git-ref ${ref.kind}`}
          title={`${ref.kind === 'tag' ? '标签' : '分支指向'}：${ref.name}`}
        >
          {ref.kind === 'tag' ? '# ' : ''}
          {ref.name}
        </span>
      ))}
    </>
  )
}
function GraphGlyph({ row, width }: { row: GraphRow; width: number }) {
  const x = (lane: number) => 12 + lane * 18
  return (
    <svg className="git-graph-glyph" width={width} height="62" viewBox={`0 0 ${width} 62`} aria-hidden="true">
      {row.incoming && <path className={`graph-color-${row.color % 6}`} d={`M ${x(row.lane)} 0 V 31`} />}
      {row.edges.map((edge, index) => (
        <path
          key={index}
          className={`graph-color-${edge.color % 6}`}
          strokeDasharray={edge.boundary ? '3 3' : undefined}
          d={
            edge.start === 'top'
              ? `M ${x(edge.from)} 0 C ${x(edge.from)} 31 ${x(edge.to)} 31 ${x(edge.to)} 62`
              : `M ${x(edge.from)} 31 C ${x(edge.from)} 47 ${x(edge.to)} 47 ${x(edge.to)} 62`
          }
        />
      ))}
      <circle className={`graph-color-${row.color % 6}`} cx={x(row.lane)} cy="31" r="4.5" />
    </svg>
  )
}
export function RepositoryGraph({
  workspace,
  runId,
  remoteChecks
}: {
  workspace: string
  runId?: string
  remoteChecks?: ReactNode
}) {
  const [history, setHistory] = useState<GitHistory>(),
    [local, setLocal] = useState<GitLocalChanges>()
  const [ref, setRef] = useState(''),
    [limit, setLimit] = useState(100),
    [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [localError, setLocalError] = useState('')
  const [selected, setSelected] = useState(''),
    [detail, setDetail] = useState<GitCommitDetails>(),
    [detailError, setDetailError] = useState('')
  const [file, setFile] = useState(''),
    [patch, setPatch] = useState<WorkspaceInspection | null>(null),
    [patchError, setPatchError] = useState(''),
    [patchLoading, setPatchLoading] = useState(false)
  const [query, setQuery] = useState(''),
    [detailOpen, setDetailOpen] = useState(false)
  const list = useRef<HTMLDivElement>(null),
    detailHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    setLocalError('')
    void Promise.allSettled([
      window.foreman.getRepositoryHistory({ workspace, runId, ref: ref || undefined, limit }),
      window.foreman.getRepositoryLocalChanges({ workspace, runId })
    ]).then(([h, l]) => {
      if (!alive) return
      if (h.status === 'fulfilled') setHistory(h.value)
      else {
        setHistory(undefined)
        setError(errorText(h.reason))
      }
      if (l.status === 'fulfilled') setLocal(l.value)
      else {
        setLocal(undefined)
        setLocalError(errorText(l.reason))
      }
      setSelected((old) =>
        old === 'local' || (h.status === 'fulfilled' && h.value.commits.some((commit) => commit.hash === old))
          ? old
          : l.status === 'fulfilled' && l.value.files.length
            ? 'local'
            : h.status === 'fulfilled'
              ? (h.value.commits[0]?.hash ?? '')
              : ''
      )
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [workspace, runId, ref, limit, revision])
  useEffect(() => {
    let alive = true
    setDetail(undefined)
    setDetailError('')
    if (selected && selected !== 'local')
      void window.foreman
        .getRepositoryCommit({ workspace, runId, hash: selected })
        .then((value) => {
          if (alive) setDetail(value)
        })
        .catch((error) => {
          if (alive) setDetailError(errorText(error))
        })
    return () => {
      alive = false
    }
  }, [workspace, runId, selected, revision])
  const files: (GitChangedFile | GitLocalFile)[] = selected === 'local' ? (local?.files ?? []) : (detail?.files ?? [])
  useEffect(() => {
    setFile((old) => (files.some((item) => fileKey(item) === old) ? old : files[0] ? fileKey(files[0]) : ''))
  }, [local, detail, selected])
  const currentFile = files.find((item) => fileKey(item) === file)
  useEffect(() => {
    let alive = true
    setPatch(null)
    setPatchError('')
    setPatchLoading(!!currentFile)
    if (currentFile) {
      const read =
        'section' in currentFile
          ? window.foreman.getRepositoryLocalPatch({
              workspace,
              runId,
              path: currentFile.path,
              section: currentFile.section
            })
          : window.foreman.getRepositoryCommitPatch({ workspace, runId, hash: selected, path: currentFile.path })
      void read
        .then((value) => {
          if (alive) setPatch(value)
        })
        .catch((error) => {
          if (alive) setPatchError(errorText(error))
        })
        .finally(() => {
          if (alive) setPatchLoading(false)
        })
    }
    return () => {
      alive = false
    }
  }, [workspace, runId, selected, currentFile, revision])
  const graph = useMemo(() => buildGitGraph(history?.commits ?? []), [history])
  const term = query.trim().toLocaleLowerCase(),
    matches =
      history?.commits.filter((commit) =>
        [commit.hash, commit.subject, commit.author, commit.committer, ...commit.refs.map((ref) => ref.name)].some(
          (value) => value.toLocaleLowerCase().includes(term)
        )
      ) ?? []
  const choose = (value: string) => {
    setSelected(value)
    setDetailOpen(true)
    requestAnimationFrame(() => detailHeading.current?.focus())
  }
  const jumpMatch = () => {
    const index = matches.findIndex((commit) => commit.hash === selected),
      next = matches[(index + 1) % matches.length]
    if (next) {
      setSelected(next.hash)
      list.current?.querySelector<HTMLElement>(`[data-hash="${next.hash}"]`)?.scrollIntoView({ block: 'nearest' })
    }
  }
  const commit = detail?.commit,
    graphWidth = graph.lanes * 18 + 12
  return (
    <div className="repository-graph-workspace">
      <div className="git-history-toolbar">
        <label className="git-ref-filter">
          <GitBranch size={15} />
          <select
            aria-label="筛选提交分支"
            value={ref}
            disabled={loading}
            onChange={(event) => {
              setRef(event.target.value)
              setLimit(100)
            }}
          >
            <option value="">所有分支与标签</option>
            {history?.head && <option value="HEAD">当前 HEAD · {history.branch || '分离头指针'}</option>}
            {(['branch', 'remote', 'tag'] as const).map((kind) => (
              <optgroup
                key={kind}
                label={kind === 'branch' ? '本地分支' : kind === 'remote' ? '远程分支（本地记录）' : '标签'}
              >
                {history?.refs
                  .filter((item) => item.kind === kind)
                  .map((item) => (
                    <option key={item.fullName} value={item.fullName}>
                      {item.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <form
          className="git-history-search"
          onSubmit={(event) => {
            event.preventDefault()
            jumpMatch()
          }}
        >
          <Search size={15} />
          <input
            aria-label="查找已加载的提交"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="提交、作者或哈希"
          />
          {term && (
            <button type="submit" disabled={!matches.length} title="定位下一个匹配">
              {matches.length} 项
            </button>
          )}
        </form>
        <button
          className="quiet-button"
          aria-label="刷新提交图"
          disabled={loading}
          onClick={() => setRevision((value) => value + 1)}
        >
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
          <span>刷新</span>
        </button>
      </div>
      {error && (
        <div className="git-notice" role="alert">
          {error}
          <button
            className="quiet-button"
            onClick={() => {
              setRef('')
              setRevision((value) => value + 1)
            }}
          >
            重新读取
          </button>
        </div>
      )}
      {localError && (
        <p className="git-notice" role="alert">
          本地改动读取失败：{localError}
        </p>
      )}
      {history?.connected === false ? (
        <div className="git-empty">
          <GitBranch size={26} />
          <h2>当前项目尚未连接 Git</h2>
          <p>请选择已有 Git 仓库，查看提交历史和本地改动。</p>
        </div>
      ) : (
        <div className={`git-browser${detailOpen ? ' detail-open' : ''}`} aria-busy={loading}>
          <section className="git-history-pane" aria-label="提交历史">
            <div className="git-pane-caption">
              <b>提交图</b>
              <span>
                {history?.branch || (history?.head ? '分离 HEAD' : '暂无提交')}
                {history?.head && (
                  <>
                    {' '}
                    · <code>{short(history.head)}</code>
                  </>
                )}
              </span>
            </div>
            <button
              className={`git-local-row${selected === 'local' ? ' selected' : ''}`}
              aria-pressed={selected === 'local'}
              onClick={() => choose('local')}
            >
              <span className="git-local-symbol">
                <GitCommitHorizontal size={17} />
              </span>
              <span>
                <b>本地改动</b>
                <small>
                  {localError
                    ? '读取失败'
                    : !local
                      ? '正在读取…'
                      : local.files.length
                        ? `${new Set(local.files.map((file) => file.path)).size} 个文件 · 尚未提交`
                        : '工作区干净'}
                </small>
              </span>
              <span className="git-local-count">
                {local?.files.length ? new Set(local.files.map((file) => file.path)).size : ''}
              </span>
            </button>
            <div
              className="git-commit-list"
              ref={list}
              tabIndex={0}
              aria-label="Git 提交图与记录"
              title="上下方向键浏览提交，Enter 查看详情"
              onKeyDown={(event) => {
                const commits = history?.commits ?? [],
                  index = commits.findIndex(
                    (commit) =>
                      commit.hash === (event.target as HTMLElement).closest<HTMLElement>('[data-hash]')?.dataset.hash
                  )
                const next =
                  event.key === 'ArrowDown'
                    ? Math.min(index + 1, commits.length - 1)
                    : event.key === 'ArrowUp'
                      ? Math.max(index - 1, 0)
                      : event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? commits.length - 1
                          : -1
                if (next < 0 || !commits[next]) return
                event.preventDefault()
                setSelected(commits[next].hash)
                list.current?.querySelector<HTMLButtonElement>(`[data-hash="${commits[next].hash}"]`)?.focus()
              }}
            >
              {history?.commits.map((commit, index) => (
                <CommitRow
                  key={commit.hash}
                  commit={commit}
                  graphRow={graph.rows[index]}
                  width={graphWidth}
                  head={history.head}
                  selected={selected === commit.hash}
                  matched={!!term && matches.some((match) => match.hash === commit.hash)}
                  tabStop={selected === commit.hash}
                  onSelect={() => choose(commit.hash)}
                />
              ))}
              {!history?.commits.length && !error && (
                <div className="git-empty" role="status">
                  {loading ? '正在读取提交历史…' : '还没有提交记录。本地改动可在上方查看。'}
                </div>
              )}
              {!!history?.commits.length && (
                <div className="git-history-end">
                  <span>{history.commits.length} 条提交 · 虚线表示未加载的父提交</span>
                  {history.hasMore &&
                    (limit < 1000 ? (
                      <button
                        className="quiet-button"
                        disabled={loading}
                        onClick={() => setLimit((value) => Math.min(value + 100, 1000))}
                      >
                        加载更多
                      </button>
                    ) : (
                      <small>已显示 1000 条，请按分支缩小范围。</small>
                    ))}
                </div>
              )}
            </div>
          </section>
          <section className="git-detail-pane" aria-label="变更详情">
            <div className="git-detail-toolbar">
              <button
                className="quiet-button git-detail-back"
                onClick={() => {
                  setDetailOpen(false)
                  requestAnimationFrame(() =>
                    (
                      (selected === 'local'
                        ? document.querySelector<HTMLButtonElement>('.git-local-row')
                        : list.current?.querySelector<HTMLButtonElement>(`[data-hash="${selected}"]`)) ?? list.current
                    )?.focus()
                  )
                }}
              >
                <ArrowLeft size={15} />
                提交列表
              </button>
              <h2 ref={detailHeading} tabIndex={-1}>
                {selected === 'local' ? '本地改动' : '提交详情'}
              </h2>
              {commit && <code>{short(commit.hash)}</code>}
            </div>
            {detailError ? (
              <p className="git-notice" role="alert">
                {detailError}
              </p>
            ) : !selected ? (
              <div className="git-empty">选择一条提交，查看具体改动。</div>
            ) : selected !== 'local' && !detail ? (
              <div className="git-empty" role="status">
                正在读取提交详情…
              </div>
            ) : (
              <div className="git-detail-content">
                {commit ? (
                  <>
                    <div className="git-commit-summary">
                      <div className="git-detail-refs">
                        {commit.hash === history?.head && <span className="git-ref head">HEAD</span>}
                        <RefLabels refs={commit.refs} />
                      </div>
                      <h3>{commit.subject}</h3>
                      <dl>
                        <dt>作者</dt>
                        <dd>
                          {commit.author} <span>&lt;{commit.authorEmail}&gt;</span>
                        </dd>
                        <dt>创作时间</dt>
                        <dd>
                          <time dateTime={commit.authoredAt} title={commit.authoredAt}>
                            {date(commit.authoredAt)}
                          </time>
                        </dd>
                        <dt>提交者</dt>
                        <dd>
                          {commit.committer} <span>&lt;{commit.committerEmail}&gt;</span>
                        </dd>
                        <dt>提交时间</dt>
                        <dd>
                          <time dateTime={commit.committedAt} title={commit.committedAt}>
                            {date(commit.committedAt)}
                          </time>
                        </dd>
                        <dt>提交</dt>
                        <dd>
                          <code className="git-full-hash">{commit.hash}</code>
                        </dd>
                        <dt>父提交</dt>
                        <dd>
                          {commit.parents.length
                            ? commit.parents.map((parent) => (
                                <button
                                  key={parent}
                                  className="git-parent-link"
                                  title={parent}
                                  onClick={() => choose(parent)}
                                >
                                  {short(parent)}
                                </button>
                              ))
                            : '根提交'}
                        </dd>
                      </dl>
                      {detail?.message !== commit.subject && <pre className="git-full-message">{detail?.message}</pre>}
                      <p className="git-comparison-note">
                        {commit.parents.length > 1
                          ? '合并提交 · 以下为与第一父提交的差异'
                          : commit.parents.length
                            ? '与父提交比较'
                            : '根提交 · 与空目录比较'}
                      </p>
                    </div>
                  </>
                ) : (
                  <p className="git-local-description">
                    {local?.branch || '分离 HEAD'} · {local?.head ? `基于 ${short(local.head)}` : '尚无首次提交'}
                    <br />
                    已暂存内容与 HEAD 比较；未暂存内容与暂存区比较。
                  </p>
                )}
                <div className="git-files-heading">
                  <b>改动文件</b>
                  <span>
                    {files.length} 项{selected === 'local' ? '（按状态分组）' : ''}
                  </span>
                </div>
                {selected === 'local' && local?.truncated && <p className="git-notice">仅显示前 2000 项本地改动。</p>}
                {!files.length ? (
                  <div className="git-empty">
                    {selected === 'local'
                      ? localError
                        ? '本地改动暂时不可用，请刷新。'
                        : '当前工作区没有未提交的改动。'
                      : '此提交没有文件差异。'}
                  </div>
                ) : (
                  <>
                    <div className="git-changed-files" aria-label="改动文件清单">
                      {files.map((item, index) => (
                        <div key={fileKey(item)}>
                          {'section' in item &&
                            (index === 0 ||
                              !('section' in files[index - 1]) ||
                              (files[index - 1] as GitLocalFile).section !== item.section) && (
                              <h4>{sectionNames[item.section]}</h4>
                            )}
                          <button
                            className={file === fileKey(item) ? 'selected' : ''}
                            aria-pressed={file === fileKey(item)}
                            onClick={() => setFile(fileKey(item))}
                          >
                            <span
                              className={`git-file-status status-${item.status[0]}`}
                              title={statusNames[item.status[0]] || item.status}
                            >
                              {item.status[0]}
                            </span>
                            <span
                              className="git-file-path"
                              title={item.oldPath ? `${item.oldPath} → ${item.path}` : item.path}
                            >
                              {item.oldPath && <small>{item.oldPath} → </small>}
                              {item.path}
                            </span>
                            <span className="git-file-counts">
                              {item.binary ? (
                                '二进制'
                              ) : item.status === '?' ? (
                                '未跟踪'
                              ) : (
                                <>
                                  <i>+{item.additions}</i>
                                  <em>−{item.deletions}</em>
                                </>
                              )}
                            </span>
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="git-selected-patch">
                      {patchError ? (
                        <p className="git-notice" role="alert">
                          {patchError}
                          <button className="quiet-button" onClick={() => setRevision((value) => value + 1)}>
                            刷新后重试
                          </button>
                        </p>
                      ) : patch && !patch.diff ? (
                        <p className="git-empty">此项没有文本差异（可能仅变更文件属性）。</p>
                      ) : currentFile && 'section' in currentFile && currentFile.section === 'conflict' && patch ? (
                        <>
                          <p className="git-comparison-note">以下为 Git 合并冲突差异，冲突尚未解决。</p>
                          <pre className="git-conflict-patch">{patch.diff}</pre>
                        </>
                      ) : (
                        <DiffPanel inspection={patch} loading={patchLoading} />
                      )}
                      {patch?.truncated && <p className="git-notice">差异内容较长，当前仅显示部分内容。</p>}
                    </div>
                  </>
                )}
              </div>
            )}
          </section>
        </div>
      )}
      {remoteChecks && (
        <details className="git-remote-checks">
          <summary>
            <ChevronDown size={15} />
            GitHub 与检查<span>远程状态、PR 和 CI</span>
          </summary>
          {remoteChecks}
        </details>
      )}
    </div>
  )
}
function CommitRow({
  commit,
  graphRow,
  width,
  head,
  selected,
  matched,
  tabStop,
  onSelect
}: {
  commit: GitCommit
  graphRow: GraphRow
  width: number
  head: string
  selected: boolean
  matched: boolean
  tabStop: boolean
  onSelect: () => void
}) {
  return (
    <button
      className={`git-commit-row${selected ? ' selected' : ''}${matched ? ' matched' : ''}`}
      data-hash={commit.hash}
      tabIndex={tabStop ? 0 : -1}
      aria-pressed={selected}
      onClick={onSelect}
      title={`${commit.subject}\n${commit.author} · 提交于 ${date(commit.committedAt)}\n${commit.hash}`}
    >
      <GraphGlyph row={graphRow} width={width} />
      <span className="git-commit-row-text">
        <span className="git-commit-title">
          {commit.hash === head && <span className="git-ref head">HEAD</span>}
          <RefLabels refs={commit.refs} />
          <b>{commit.subject}</b>
        </span>
        <span className="git-commit-meta">
          <span>{commit.author}</span>
          <code>{short(commit.hash)}</code>
          <time dateTime={commit.committedAt}>{date(commit.committedAt)}</time>
        </span>
      </span>
    </button>
  )
}
