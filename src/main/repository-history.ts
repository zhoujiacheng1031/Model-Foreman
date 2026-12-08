import { execFile } from 'node:child_process'
import { lstat, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { WorkspaceInspection } from '../shared/contracts'
import type { WorkspaceFileRequest } from '../shared/workspace-files'
import type {
  GitChangedFile,
  GitCommit,
  GitCommitDetails,
  GitCommitPatchRequest,
  GitCommitRequest,
  GitHistory,
  GitHistoryRequest,
  GitLocalChanges,
  GitLocalFile,
  GitLocalPatchRequest,
  GitReference,
  GitWorkspaceRequest
} from '../shared/repository-history'
import { WorkspaceFiles } from './workspace/files'
import { parseNumstat } from './workspace/changes'

const execute = promisify(execFile)
const format = '%H%x00%P%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%s'
const maxDiff = 500_000
function assertHash(hash: string) {
  if (typeof hash !== 'string' || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(hash))
    throw new Error('提交标识无效，请从历史列表选择提交')
}
function assertPath(path: string) {
  if (
    typeof path !== 'string' ||
    !path ||
    path.includes('\0') ||
    /^[\\/]|^[a-z]:/i.test(path) ||
    path.split(/[\\/]/).some((part) => part === '..' || part === '.git')
  )
    throw new Error('文件路径必须位于当前仓库内')
}
export function parseGitCommits(raw: string, refs: GitReference[] = []): GitCommit[] {
  const fields = raw.split('\0'),
    commits: GitCommit[] = []
  for (let i = 0; i + 8 < fields.length; i += 9) {
    const [hash, parents, author, authorEmail, authoredAt, committer, committerEmail, committedAt, subject] =
      fields.slice(i, i + 9)
    if (!hash) continue
    commits.push({
      hash,
      parents: parents.split(' ').filter(Boolean),
      author,
      authorEmail,
      authoredAt,
      committer,
      committerEmail,
      committedAt,
      subject,
      refs: refs.filter((ref) => ref.hash === hash)
    })
  }
  return commits
}
export function parseGitFileChanges(names: string, counts: string): GitChangedFile[] {
  const fields = names.split('\0'),
    stats = parseNumstat(counts),
    files: GitChangedFile[] = []
  for (let i = 0; i < fields.length && fields[i]; ) {
    const status = fields[i++],
      first = fields[i++]
    const renamed = /^[RC]/.test(status),
      path = renamed ? fields[i++] : first
    if (!path) continue
    const stat = stats.find((file) => file.path === path)
    files.push({
      path,
      ...(renamed ? { oldPath: first } : {}),
      status,
      additions: stat?.additions ?? 0,
      deletions: stat?.deletions ?? 0,
      binary: stat?.binary ?? false
    })
  }
  return files
}

/** All commands are local reads. No checkout, fetch, index refresh, diff drivers or text conversion. */
export class RepositoryHistory {
  constructor(private readonly rootFor: (request: WorkspaceFileRequest) => Promise<string>) {}
  private async git(root: string, args: string[]) {
    const operation = execute(
      'git',
      [
        '--literal-pathspecs',
        '-c',
        'color.ui=false',
        '-c',
        'core.quotepath=false',
        '-c',
        'core.fsmonitor=false',
        '-C',
        root,
        ...args
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024
      }
    )
    operation.child.stdin?.end()
    return (await operation).stdout
  }
  private async root(input: GitWorkspaceRequest) {
    if (!input || typeof input.workspace !== 'string') throw new Error('项目路径无效')
    const authorized = await this.rootFor({ ...input, path: '' })
    return this.git(authorized, ['rev-parse', '--show-toplevel']).then(
      (value) => value.replace(/\r?\n$/, ''),
      (error: { code?: number; stderr?: string }) => {
        if (error.code === 128 && /not a git repository/i.test(error.stderr ?? '')) return ''
        throw error
      }
    )
  }
  private async identity(root: string) {
    const [head, branch] = await Promise.all([
      this.git(root, ['rev-parse', '--verify', 'HEAD']).then(
        (value) => value.trim(),
        () => ''
      ),
      this.git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).then(
        (value) => value.trim(),
        () => ''
      )
    ])
    return { head, branch }
  }
  private async references(root: string): Promise<GitReference[]> {
    const raw = await this.git(root, [
      'for-each-ref',
      '--format=%(refname)%00%(objectname)%00%(*objectname)',
      'refs/heads',
      'refs/remotes',
      'refs/tags'
    ])
    return raw
      .trimEnd()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [fullName, object, peeled] = line.split('\0')
        const kind = fullName.startsWith('refs/heads/')
          ? 'branch'
          : fullName.startsWith('refs/remotes/')
            ? 'remote'
            : 'tag'
        return { fullName, name: fullName.replace(/^refs\/(heads|remotes|tags)\//, ''), hash: peeled || object, kind }
      })
  }
  async history(input: GitHistoryRequest): Promise<GitHistory> {
    const root = await this.root(input),
      limit = Math.max(1, Math.min(1000, Math.floor(Number(input.limit) || 100)))
    if (!root) return { connected: false, head: '', branch: '', commits: [], refs: [], hasMore: false, limit }
    const [identity, refs] = await Promise.all([this.identity(root), this.references(root)])
    if (input.ref && input.ref !== 'HEAD' && !refs.some((ref) => ref.fullName === input.ref))
      throw new Error('分支或标签已变化，请刷新提交图')
    const revisions = input.ref ? [input.ref] : ['--all', ...(identity.head ? ['HEAD'] : [])]
    const raw =
      identity.head || refs.length
        ? await this.git(root, [
            'log',
            '--topo-order',
            '--no-show-signature',
            '--no-notes',
            '-z',
            `--format=${format}`,
            `--max-count=${limit + 1}`,
            ...revisions,
            '--'
          ])
        : ''
    const commits = parseGitCommits(raw, refs)
    return {
      connected: true,
      ...identity,
      commits: commits.slice(0, limit),
      refs,
      hasMore: commits.length > limit,
      limit
    }
  }
  private async commitAt(root: string, hash: string, refs: GitReference[] = []) {
    assertHash(hash)
    const raw = await this.git(root, [
      'show',
      '-s',
      '--no-show-signature',
      '--no-notes',
      '-z',
      `--format=${format}`,
      `${hash}^{commit}`,
      '--'
    ])
    const commit = parseGitCommits(raw, refs)[0]
    if (!commit || commit.hash !== hash.toLowerCase()) throw new Error('此提交已不可读取，请刷新提交图')
    return commit
  }
  private comparison(commit: GitCommit, options: string[], paths: string[] = []) {
    return commit.parents.length
      ? [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--find-renames',
          ...options,
          commit.parents[0],
          commit.hash,
          '--',
          ...paths
        ]
      : [
          'diff-tree',
          '--root',
          '-r',
          '--no-commit-id',
          '--no-ext-diff',
          '--no-textconv',
          '--find-renames',
          ...options,
          commit.hash,
          '--',
          ...paths
        ]
  }
  private async committedFiles(root: string, commit: GitCommit) {
    const [names, stats] = await Promise.all([
      this.git(root, this.comparison(commit, ['--name-status', '-z'])),
      this.git(root, this.comparison(commit, ['--numstat', '-z']))
    ])
    return parseGitFileChanges(names, stats)
  }
  async commit(input: GitCommitRequest): Promise<GitCommitDetails> {
    assertHash(input.hash)
    const root = await this.root(input)
    if (!root) throw new Error('当前项目没有可读取的 Git 仓库')
    const commit = await this.commitAt(root, input.hash, await this.references(root))
    const [message, files] = await Promise.all([
      this.git(root, ['show', '-s', '--no-show-signature', '--no-notes', '--format=%B', commit.hash, '--']),
      this.committedFiles(root, commit)
    ])
    return { commit, message: message.trimEnd(), files, comparisonParent: commit.parents[0] }
  }
  private inspection(diff: string, file: GitChangedFile): WorkspaceInspection {
    return {
      diff: diff.slice(0, maxDiff) + (diff.length > maxDiff ? '\n[差异较长，仅显示前 50 万字符。]' : ''),
      stat: '',
      files: [file],
      filesChanged: 1,
      additions: file.additions,
      deletions: file.deletions,
      truncated: diff.length > maxDiff
    }
  }
  async commitPatch(input: GitCommitPatchRequest): Promise<WorkspaceInspection> {
    assertHash(input.hash)
    assertPath(input.path)
    const root = await this.root(input)
    if (!root) throw new Error('当前项目没有可读取的 Git 仓库')
    const commit = await this.commitAt(root, input.hash),
      file = (await this.committedFiles(root, commit)).find((file) => file.path === input.path)
    if (!file) throw new Error('此文件不在该提交的变更清单中')
    return this.inspection(
      await this.git(
        root,
        this.comparison(commit, ['--patch', '--unified=3'], [file.path, ...(file.oldPath ? [file.oldPath] : [])])
      ),
      file
    )
  }
  async local(input: GitWorkspaceRequest): Promise<GitLocalChanges> {
    const root = await this.root(input)
    if (!root) return { connected: false, head: '', branch: '', files: [], truncated: false }
    const [identity, status, stagedNames, stagedStats, unstagedNames, unstagedStats] = await Promise.all([
      this.identity(root),
      this.git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
      this.git(root, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--find-renames', '--name-status', '-z']),
      this.git(root, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--find-renames', '--numstat', '-z']),
      this.git(root, ['diff', '--no-ext-diff', '--no-textconv', '--find-renames', '--name-status', '-z']),
      this.git(root, ['diff', '--no-ext-diff', '--no-textconv', '--find-renames', '--numstat', '-z'])
    ])
    const files: GitLocalFile[] = [
      ...parseGitFileChanges(stagedNames, stagedStats)
        .filter((file) => file.status !== 'U')
        .map((file) => ({ ...file, section: 'staged' as const })),
      ...parseGitFileChanges(unstagedNames, unstagedStats)
        .filter((file) => file.status !== 'U')
        .map((file) => ({ ...file, section: 'unstaged' as const }))
    ]
    const records = status.split('\0')
    for (let i = 0; i < records.length && records[i]; i++) {
      const code = records[i].slice(0, 2),
        path = records[i].slice(3)
      if (/[RC]/.test(code)) i++
      if (code === '??' || ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(code)) {
        if (code !== '??') for (let n = files.length - 1; n >= 0; n--) if (files[n].path === path) files.splice(n, 1)
        files.push({
          path,
          status: code === '??' ? '?' : 'U',
          additions: 0,
          deletions: 0,
          binary: false,
          section: code === '??' ? 'untracked' : 'conflict'
        })
      }
    }
    return { connected: true, ...identity, files: files.slice(0, 2000), truncated: files.length > 2000 }
  }
  async localPatch(input: GitLocalPatchRequest): Promise<WorkspaceInspection> {
    assertPath(input.path)
    if (!['staged', 'unstaged', 'untracked', 'conflict'].includes(input.section)) throw new Error('改动分类无效')
    const snapshot = await this.local(input),
      file = snapshot.files.find((file) => file.path === input.path && file.section === input.section)
    if (!file) throw new Error('文件状态已变化，请刷新本地改动')
    const root = await this.root(input)
    if (input.section === 'untracked') {
      const symbolic = (await lstat(join(root, input.path))).isSymbolicLink()
      const preview = symbolic
        ? { text: await readlink(join(root, input.path)), bytes: 0, binary: false, truncated: false }
        : await new WorkspaceFiles(async () => root).read({
            workspace: input.workspace,
            runId: input.runId,
            path: input.path
          })
      const lines = preview.text.split('\n')
      if (lines.at(-1) === '') lines.pop()
      const names = [JSON.stringify(`a/${file.path}`), JSON.stringify(`b/${file.path}`)]
      const diff =
        `diff --git ${names.join(' ')}\nnew file mode ${symbolic ? '120000' : '100644'}\n--- /dev/null\n+++ ${names[1]}\n` +
        (preview.binary
          ? '二进制文件：不提供文本差异。'
          : lines.length
            ? `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => '+' + line).join('\n')}\n${preview.text.endsWith('\n') ? '' : '\\ No newline at end of file\n'}`
            : '[空文件]')
      return {
        ...this.inspection(diff, { ...file, additions: lines.length, binary: preview.binary }),
        truncated: preview.truncated || diff.length > maxDiff
      }
    }
    return this.inspection(
      await this.git(root, [
        'diff',
        ...(input.section === 'staged' ? ['--cached'] : []),
        '--no-ext-diff',
        '--no-textconv',
        '--find-renames',
        '--unified=3',
        '--',
        file.path,
        ...(file.oldPath ? [file.oldPath] : [])
      ]),
      file
    )
  }
}
