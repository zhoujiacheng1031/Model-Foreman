import { ChevronDown, FileCode2, FileDiff, LoaderCircle } from 'lucide-react'
import type { WorkspaceInspection } from '../../shared/contracts'
import './diff-view.css'

export interface PatchLine { text: string; kind: 'context' | 'added' | 'removed' | 'hunk' | 'meta'; oldLine?: number; newLine?: number }
export interface FilePatch { path: string; additions: number; deletions: number; lines: PatchLine[] }

function patchPath(value: string) {
  const path = value.split('\t')[0]
  try { return (path.startsWith('"') ? JSON.parse(path) as string : path).replace(/^[ab]\//, '') } catch { return path.replace(/^[ab]\//, '') }
}

/** Keep metadata for binary/rename patches and derive line numbers from each hunk. */
export function parsePatch(diff: string): FilePatch[] {
  const files: FilePatch[] = []
  let current: FilePatch | undefined
  let oldLine = 0, newLine = 0, inHunk = false
  const rows = diff.replace(/\r\n/g, '\n').split('\n')
  if (rows.at(-1) === '') rows.pop()
  for (const row of rows) {
    if (row.startsWith('diff --git ')) {
      current = { path: row.slice(11).replace(/^.*? b\//, ''), additions: 0, deletions: 0, lines: [] }
      files.push(current); inHunk = false
      continue
    }
    if (!current) { current = { path: '变更内容', additions: 0, deletions: 0, lines: [] }; files.push(current) }
    if (!inHunk && row.startsWith('+++ ')) { if (row.slice(4) !== '/dev/null') current.path = patchPath(row.slice(4)); continue }
    if (!inHunk && row.startsWith('--- ')) { if (current.path === '变更内容' || row.slice(4) !== '/dev/null') current.path = patchPath(row.slice(4)); continue }
    const hunk = row.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hunk) {
      oldLine = Number(hunk[1]); newLine = Number(hunk[2]); inHunk = true
      current.lines.push({ text: row, kind: 'hunk' }); continue
    }
    if (inHunk && row.startsWith('+')) { current.additions++; current.lines.push({ text: row.slice(1), kind: 'added', newLine: newLine++ }) }
    else if (inHunk && row.startsWith('-')) { current.deletions++; current.lines.push({ text: row.slice(1), kind: 'removed', oldLine: oldLine++ }) }
    else if (inHunk && row.startsWith(' ')) current.lines.push({ text: row.slice(1), kind: 'context', oldLine: oldLine++, newLine: newLine++ })
    else if (!/^(index |--- |\+\+\+ )/.test(row)) current.lines.push({ text: row, kind: 'meta' })
  }
  return files
}

function CodeText({ text, path }: { text: string; path: string }) {
  // Restrict lexical colors to supported source files; all code remains escaped React text.
  if (!/\.(?:[cm]?[jt]sx?|json|css|html|py|rs|go|sh|ya?ml)$/.test(path)) return <>{text || ' '}</>
  const parts = text.split(/((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\/.*$|\b(?:import|from|export|default|function|const|let|var|return|async|await|if|else|try|catch|throw|new|class|interface|type|true|false|null|undefined|def|fn|pub|use|as|string|number|boolean)\b|\b\d+(?:\.\d+)?\b)/g)
  return <>{parts.map((part, i) => !part ? null : <span className={`code-token ${/^["'`]/.test(part) ? 'syntax-string' : part.startsWith('//') ? 'syntax-comment' : /^\d/.test(part) ? 'syntax-number' : /^(?:import|from|export|default|function|const|let|var|return|async|await|if|else|try|catch|throw|new|class|interface|type|true|false|null|undefined|def|fn|pub|use|as|string|number|boolean)$/.test(part) ? 'syntax-keyword' : ''}`} key={i}>{part}</span>)}</>
}

export function DiffPanel({ inspection, loading }: { inspection: WorkspaceInspection | null; loading: boolean }) {
  const files = inspection?.diff ? parsePatch(inspection.diff) : []
  return <section className="diff-panel" aria-label="文件变更" aria-busy={loading}>
    <div className="diff-heading"><span><FileDiff size={18} />{inspection ? `${inspection.filesChanged} 个文件` : '变更快照'}</span>{inspection && <div className="diff-metrics"><i>+{inspection.additions}</i><em>−{inspection.deletions}</em></div>}</div>
    {loading ? <div className="diff-empty"><LoaderCircle className="spin" size={18} />正在读取变更…</div>
      : !inspection ? <div className="diff-empty">尚无变更快照，请使用上方的检查变更操作。</div>
      : files.length ? <div className="diff-file-list">{files.map((file, index) => <details className="diff-file" open key={`${file.path}-${index}`}>
        <summary><ChevronDown size={17} /><FileCode2 size={17} /><span className="diff-file-name" title={file.path}>{file.path}</span><span className="diff-file-counts"><i>+{file.additions}</i><em>−{file.deletions}</em></span></summary>
        <pre className="diff-code" aria-label={`${file.path} 的变更`}>{file.lines.map((line, i) => <span className={`diff-row ${line.kind}`} role="group" aria-label={line.kind === 'added' ? `新增，第 ${line.newLine} 行` : line.kind === 'removed' ? `删除，第 ${line.oldLine} 行` : undefined} key={i}><span className="diff-line-number" aria-hidden="true">{line.newLine ?? line.oldLine ?? ''}</span><span className="diff-sign" aria-hidden="true">{line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ''}</span><code>{line.kind === 'hunk' || line.kind === 'meta' ? line.text : <CodeText text={line.text} path={file.path} />}</code></span>)}</pre>
      </details>)}</div> : <div className="diff-empty">当前 worktree 没有文件变更。</div>}
  </section>
}
