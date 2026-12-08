import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile, symlink, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { RepositoryHistory } from '../src/main/repository-history'

const roots: string[] = []
const git = (root: string, ...args: string[]) =>
  execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
async function repo() {
  const root = await mkdtemp(join(tmpdir(), 'foreman-git-graph-'))
  roots.push(root)
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Committer')
  git(root, 'config', 'user.email', 'committer@example.test')
  const service = new RepositoryHistory(async (input) => {
    if (input.workspace !== root || input.runId === 'foreign') throw Error('unauthorized')
    return root
  })
  return { root, service, input: { workspace: root } }
}
function commit(root: string, message: string) {
  git(root, 'add', '--all')
  git(root, 'commit', '-m', message, '--author=Author <author@example.test>')
  return git(root, 'rev-parse', 'HEAD')
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
describe('read-only repository history', () => {
  it('reports an inaccessible workspace as a read error instead of a non-Git project', async () => {
    const { root, input } = await repo()
    const service = new RepositoryHistory(async () => join(root, 'missing'))
    await expect(service.history(input)).rejects.toThrow()
  })
  it('reads real branch topology, refs and distinct author/committer metadata; merge files compare to first parent', async () => {
    const { root, service, input } = await repo()
    await writeFile(join(root, 'base.txt'), 'base\n')
    const first = commit(root, 'Initial commit')
    git(root, 'checkout', '-b', 'feature')
    await writeFile(join(root, 'feature.txt'), 'feature\n')
    const feature = commit(root, 'Feature work')
    git(root, 'checkout', 'main')
    await writeFile(join(root, 'main.txt'), 'main\n')
    const main = commit(root, 'Main work')
    git(root, 'merge', '--no-ff', 'feature', '-m', 'Merge feature')
    const merge = git(root, 'rev-parse', 'HEAD')
    git(root, 'tag', '-a', 'v1', '-m', 'Release')
    const history = await service.history(input)
    expect(history.head).toBe(merge)
    expect(history.branch).toBe('main')
    expect(history.commits).toHaveLength(4)
    expect(history.commits[0].parents).toEqual([main, feature])
    expect(history.commits.at(-1)?.hash).toBe(first)
    expect(history.refs.find((ref) => ref.name === 'v1')).toMatchObject({ hash: merge, kind: 'tag' })
    const details = await service.commit({ ...input, hash: merge })
    expect(details.comparisonParent).toBe(main)
    expect(details.files.map((file) => file.path)).toEqual(['feature.txt'])
    const authored = await service.commit({ ...input, hash: feature })
    expect(authored.commit).toMatchObject({
      author: 'Author',
      authorEmail: 'author@example.test',
      committer: 'Committer',
      committerEmail: 'committer@example.test'
    })
    expect(Date.parse(authored.commit.committedAt)).toBeGreaterThan(0)
    const rootDetails = await service.commit({ ...input, hash: first })
    expect(rootDetails.files[0]).toMatchObject({ path: 'base.txt', status: 'A', additions: 1 })
    expect((await service.commitPatch({ ...input, hash: first, path: 'base.txt' })).diff).toContain('+base')
    const filtered = await service.history({ ...input, ref: 'refs/heads/feature', limit: 1 })
    expect(filtered.commits.map((commit) => commit.hash)).toEqual([feature])
    expect(filtered.hasMore).toBe(true)
    await expect(service.history({ ...input, ref: '--output=unsafe' })).rejects.toThrow('分支或标签')
  }, 20_000)
  it('preserves Unicode, spaces, binary files, renames and deletions in structured file details', async () => {
    const { root, service, input } = await repo()
    await writeFile(join(root, '原 文件.txt'), 'hello\n')
    await writeFile(join(root, 'deleted.txt'), 'gone\n')
    commit(root, 'Start')
    git(root, 'mv', '原 文件.txt', '新 文件.txt')
    await rm(join(root, 'deleted.txt'))
    await writeFile(join(root, 'binary.dat'), Buffer.from([0, 1, 2]))
    const hash = commit(root, 'Rename and remove')
    const details = await service.commit({ ...input, hash })
    expect(details.files).toContainEqual(
      expect.objectContaining({
        path: '新 文件.txt',
        oldPath: '原 文件.txt',
        status: 'R100',
        additions: 0,
        deletions: 0
      })
    )
    expect(details.files).toContainEqual(expect.objectContaining({ path: 'binary.dat', binary: true }))
    expect(details.files).toContainEqual(expect.objectContaining({ path: 'deleted.txt', status: 'D', deletions: 1 }))
    expect((await service.commitPatch({ ...input, hash, path: '新 文件.txt' })).diff).toContain('rename from')
    for (const path of ['../secret', '.git/config', 'not-in-commit'])
      await expect(service.commitPatch({ ...input, hash, path })).rejects.toThrow()
    await expect(service.commit({ ...input, hash: 'HEAD' })).rejects.toThrow('提交标识')
    await expect(service.history({ ...input, runId: 'foreign' })).rejects.toThrow('unauthorized')
  }, 15_000)
  it('keeps staged and unstaged changes separate even when the worktree equals HEAD, and never changes the index', async () => {
    const { root, service, input } = await repo()
    await writeFile(join(root, 'same.txt'), 'original\n')
    commit(root, 'Start')
    await writeFile(join(root, 'same.txt'), 'staged\n')
    git(root, 'add', 'same.txt')
    await writeFile(join(root, 'same.txt'), 'original\n')
    await writeFile(join(root, 'new 文件.txt'), 'new\n')
    const index = await readFile(join(root, '.git', 'index')),
      status = git(root, 'status', '--porcelain=v1')
    const local = await service.local(input)
    expect(local.files.filter((file) => file.path === 'same.txt').map((file) => file.section)).toEqual([
      'staged',
      'unstaged'
    ])
    expect((await service.localPatch({ ...input, path: 'same.txt', section: 'staged' })).diff).toContain('+staged')
    expect((await service.localPatch({ ...input, path: 'same.txt', section: 'unstaged' })).diff).toContain('+original')
    expect((await service.localPatch({ ...input, path: 'new 文件.txt', section: 'untracked' })).diff).toContain('+new')
    await service.history(input)
    expect(await readFile(join(root, '.git', 'index'))).toEqual(index)
    expect(git(root, 'status', '--porcelain=v1')).toBe(status)
    await rm(join(root, 'new 文件.txt'))
    await expect(service.localPatch({ ...input, path: 'new 文件.txt', section: 'untracked' })).rejects.toThrow(
      '文件状态'
    )
  }, 15_000)
  it('handles unborn repositories and non-Git directories without inventing commits', async () => {
    const { root, service, input } = await repo()
    await writeFile(join(root, 'first.txt'), 'first\n')
    git(root, 'add', 'first.txt')
    expect(await service.history(input)).toMatchObject({ connected: true, head: '', commits: [] })
    expect((await service.local(input)).files).toContainEqual(
      expect.objectContaining({ path: 'first.txt', section: 'staged' })
    )
    expect((await service.localPatch({ ...input, path: 'first.txt', section: 'staged' })).diff).toContain('+first')
    await rm(join(root, '.git'), { recursive: true })
    expect(await service.history(input)).toMatchObject({ connected: false, commits: [] })
  }, 10_000)
  it('reports conflicts once and reads their real merge diff', async () => {
    const { root, service, input } = await repo()
    await writeFile(join(root, 'conflict.txt'), 'base\n')
    commit(root, 'Base')
    git(root, 'checkout', '-b', 'feature')
    await writeFile(join(root, 'conflict.txt'), 'feature\n')
    commit(root, 'Feature')
    git(root, 'checkout', 'main')
    await writeFile(join(root, 'conflict.txt'), 'main\n')
    commit(root, 'Main')
    try {
      git(root, 'merge', 'feature')
    } catch {}
    expect((await service.local(input)).files).toEqual([
      expect.objectContaining({ path: 'conflict.txt', section: 'conflict', status: 'U' })
    ])
    expect((await service.localPatch({ ...input, path: 'conflict.txt', section: 'conflict' })).diff).toContain(
      '<<<<<<<'
    )
  }, 15_000)
  it.skipIf(process.platform === 'win32')(
    'previews an untracked symlink target without reading its destination',
    async () => {
      const { root, service, input } = await repo()
      const outside = await mkdtemp(join(tmpdir(), 'foreman-git-outside-'))
      roots.push(outside)
      await writeFile(join(outside, 'secret'), 'PRIVATE CONTENT')
      await symlink(join(outside, 'secret'), join(root, 'linked'))
      const patch = await service.localPatch({ ...input, path: 'linked', section: 'untracked' })
      expect(patch.diff).toContain('120000')
      expect(patch.diff).toContain(join(outside, 'secret'))
      expect(patch.diff).not.toContain('PRIVATE CONTENT')
      await mkdir(join(root, 'dir'))
      await writeFile(join(root, 'dir', 'tab\t文件.txt'), 'tabbed\n')
      expect((await service.local(input)).files.some((file) => file.path === 'dir/tab\t文件.txt')).toBe(true)
    }
  )
})
