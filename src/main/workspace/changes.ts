import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { WorkspaceInspection } from '../../shared/contracts'

const execute = promisify(execFile)
export function parseNumstat(value: string): NonNullable<WorkspaceInspection['files']> {
  const records = value.split('\0'), files: NonNullable<WorkspaceInspection['files']> = []
  for (let i = 0; i < records.length; i++) {
    if (!records[i]) continue
    const match = records[i].match(/^([^\t]+)\t([^\t]+)\t([\s\S]*)$/)
    if (!match) continue
    let path = match[3], oldPath: string | undefined
    if (!path) { oldPath = records[++i]; path = records[++i] ?? '' } // -z rename: counts, old path, new path
    if (!path) continue
    files.push({ path, ...(oldPath ? { oldPath } : {}), additions: Number.isFinite(Number(match[1])) ? Number(match[1]) : 0, deletions: Number.isFinite(Number(match[2])) ? Number(match[2]) : 0, binary: match[1] === '-' || match[2] === '-' })
  }
  return files
}

/** Reads staged, unstaged and untracked changes using a disposable index, never the user's index. */
export async function readWorkspaceChanges(workspace: string, baseCommit = 'HEAD', limit = 2000000): Promise<WorkspaceInspection> {
  const scratch = await mkdtemp(join(tmpdir(), 'foreman-context-diff-'))
  const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index'), GIT_OPTIONAL_LOCKS: '0' }
  const git = async (args: string[]) => { const operation = execute('git', ['-C', workspace, ...args], { env, timeout: 30000, maxBuffer: 16 * 1024 * 1024 }); operation.child.stdin?.end(); return (await operation).stdout }
  try {
    const hasHead = await git(['rev-parse', '--verify', 'HEAD']).then(() => true, () => false)
    await git(hasHead ? ['read-tree', 'HEAD'] : ['read-tree', '--empty'])
    await git(['add', '-N', '--', '.'])
    const base = hasHead ? [baseCommit] : []
    const [diff, stat, numstat] = await Promise.all([
      git(['diff', '--no-ext-diff', '--no-textconv', '--unified=3', ...base]),
      git(['diff', '--no-ext-diff', '--no-textconv', '--stat', ...base]),
      git(['diff', '--no-ext-diff', '--no-textconv', '--numstat', '-z', ...base])
    ])
    const files = parseNumstat(numstat), truncated = diff.length > limit
    return { diff: truncated ? `${diff.slice(0,limit)}\n[差异内容较长，已截断显示；文件列表与统计保留完整。]` : diff, stat, files, filesChanged: files.length, additions: files.reduce((n,f) => n+f.additions,0), deletions: files.reduce((n,f) => n+f.deletions,0), truncated }
  } finally { await rm(scratch, { recursive: true, force: true }) }
}
