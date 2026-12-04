import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { workspaceContentTree } from '../src/main/workspace/content-tree'

it('内容快照覆盖未跟踪与未暂存改动，跨提交保持一致且不修改原 index 或对象库', async () => {
  const root = mkdtempSync(join(tmpdir(), 'foreman-content-tree-'))
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  try {
    git('init'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid')
    writeFileSync(join(root, 'a.txt'), 'base'); git('add', '.'); git('commit', '-m', 'base')
    writeFileSync(join(root, 'a.txt'), 'staged'); git('add', '.')
    writeFileSync(join(root, 'a.txt'), 'unstaged'); writeFileSync(join(root, 'b.txt'), 'untracked')
    const index = readFileSync(join(root, '.git', 'index'))
    const objects = readdirSync(join(root, '.git', 'objects'), { recursive: true }).sort()
    const before = await workspaceContentTree(root)
    expect(readFileSync(join(root, '.git', 'index'))).toEqual(index)
    expect(readdirSync(join(root, '.git', 'objects'), { recursive: true }).sort()).toEqual(objects)
    writeFileSync(join(root, 'b.txt'), 'changed')
    expect(await workspaceContentTree(root)).not.toBe(before)
    writeFileSync(join(root, 'b.txt'), 'untracked'); git('add', '.'); git('commit', '-m', 'same content')
    expect(await workspaceContentTree(root)).toBe(before)
    rmSync(join(root, 'a.txt'))
    expect(await workspaceContentTree(root)).not.toBe(before)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
