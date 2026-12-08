// Synthetic renderer data only; real Git semantics are exercised in repository-history.test.ts.
{
  const params = new URLSearchParams(location.search),
    fixture = params.get('git-fixture'),
    clone = (value) => structuredClone(value)
  const hashes = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, String(n).repeat(40)]))
  const refs = [
    { name: 'main', fullName: 'refs/heads/main', hash: hashes[9], kind: 'branch' },
    { name: 'feature/token-rotation', fullName: 'refs/heads/feature/token-rotation', hash: hashes[8], kind: 'branch' },
    { name: 'origin/main', fullName: 'refs/remotes/origin/main', hash: hashes[7], kind: 'remote' },
    { name: 'v2.0.6', fullName: 'refs/tags/v2.0.6', hash: hashes[6], kind: 'tag' }
  ]
  const commit = (n, parents, subject, author = 'Lin') => ({
    hash: hashes[n],
    parents: parents.map((n) => hashes[n]),
    subject,
    author,
    authorEmail: author.toLowerCase() + '@example.test',
    authoredAt: `2026-12-0${n}T09:24:00+08:00`,
    committer: 'Foreman',
    committerEmail: 'foreman@example.test',
    committedAt: `2026-12-0${n}T10:32:00+08:00`,
    refs: refs.filter((ref) => ref.hash === hashes[n])
  })
  const commits = [
    commit(9, [7, 8], '合并令牌轮换：保留接口并补齐测试'),
    commit(8, [6], '补充并发刷新与重放检测', 'Chen'),
    commit(7, [6], '整理主对话与任务交付流程'),
    commit(6, [5], '发布 2.0.6，修复日志底部显示'),
    commit(5, [4], '为独立验证记录退出码和命令', 'Chen'),
    commit(4, [], '建立项目与协作工作流')
  ]
  const files = [
    { path: 'src/auth/token.ts', status: 'M', additions: 8, deletions: 2, binary: false },
    { path: 'tests/auth/令牌轮换.test.ts', status: 'A', additions: 24, deletions: 0, binary: false }
  ]
  const requests = []
  window.repositoryGraphQA = { requests, hashes }
  const record = (kind, input) => {
    requests.push({ kind, ...input })
    if (fixture === 'error') throw Error('Git 仓库暂时不可读（演示错误）')
  }
  const localFiles = [
    { path: 'README.md', status: 'M', additions: 2, deletions: 1, binary: false, section: 'staged' },
    { path: 'README.md', status: 'M', additions: 1, deletions: 0, binary: false, section: 'unstaged' },
    { path: 'docs/协作说明.md', status: '?', additions: 0, deletions: 0, binary: false, section: 'untracked' }
  ]
  window.foreman.getRepositoryHistory = async (input) => {
    record('history', input)
    let rows = clone(commits),
      selected = refs.find((ref) => ref.fullName === input.ref)
    if (selected) {
      const seen = new Set(),
        visit = (hash) => {
          if (seen.has(hash)) return
          seen.add(hash)
          commits.find((commit) => commit.hash === hash)?.parents.forEach(visit)
        }
      visit(selected.hash)
      rows = rows.filter((commit) => seen.has(commit.hash))
    }
    if (fixture === 'empty' || fixture === 'nongit') rows = []
    return {
      connected: fixture !== 'nongit',
      head: fixture === 'empty' ? '' : hashes[9],
      branch: input.runId ? 'foreman/token' : input.workspace.endsWith('secondary') ? 'develop' : 'main',
      commits: rows,
      refs: fixture === 'empty' ? [] : clone(refs),
      hasMore: false,
      limit: input.limit ?? 100
    }
  }
  window.foreman.getRepositoryCommit = async (input) => {
    record('commit', input)
    const commit = commits.find((commit) => commit.hash === input.hash)
    if (!commit) throw Error('提交不存在')
    return {
      commit: clone(commit),
      message: commit.subject + '\n\n保持公开接口兼容；新增令牌轮换与并发回归验证。',
      files: clone(files),
      comparisonParent: commit.parents[0]
    }
  }
  window.foreman.getRepositoryLocalChanges = async (input) => {
    record('local', input)
    return {
      connected: fixture !== 'nongit',
      head: fixture === 'empty' ? '' : hashes[9],
      branch: input.runId ? 'foreman/token' : 'main',
      files: fixture === 'empty' || fixture === 'nongit' ? [] : clone(localFiles),
      truncated: false
    }
  }
  const patch = (input, local = false) => {
    record(local ? 'local-patch' : 'commit-patch', input)
    return {
      diff: `diff --git a/${input.path} b/${input.path}\n--- a/${input.path}\n+++ b/${input.path}\n@@ -1 +1,2 @@\n-export const token = "old"\n+export const token = "rotated"\n+// ${local ? input.section : '历史提交'}：保留接口与验证证据\n`,
      stat: '',
      files: [{ ...files[0], path: input.path }],
      filesChanged: 1,
      additions: 2,
      deletions: 1,
      truncated: false
    }
  }
  window.foreman.getRepositoryCommitPatch = async (input) => patch(input)
  window.foreman.getRepositoryLocalPatch = async (input) => patch(input, true)
}
