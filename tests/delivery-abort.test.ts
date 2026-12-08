import { rmSync } from './helpers/database'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DeliveryService } from '../src/main/delivery'
import { LocalVerificationModule } from '../src/main/verification/local-verification'
import { approved, recoveryFixture, report, step } from './helpers/recovery'

async function completedFixture() {
  const f = await recoveryFixture([step('a')])
  writeFileSync(join(f.read().executionWorkspace!, 'a.txt'), 'a')
  const verification = await new LocalVerificationModule().verify(f.read().executionWorkspace!, f.settings.verification)
  f.db.updateRun(f.id, { status: 'completed', implementationReport: report('a'), reviewDecision: { ...approved, verdict: 'approved' }, verification })
  const service = new DeliveryService(f.db, f.manager, () => {})
  return { ...f, service }
}

function userChanges(f: Awaited<ReturnType<typeof completedFixture>>) {
  writeFileSync(join(f.root, 'original.txt'), '已暂存')
  f.git('add', 'original.txt')
  writeFileSync(join(f.root, 'original.txt'), '未暂存')
  writeFileSync(join(f.root, 'notes.txt'), '用户笔记')
  return f.git('status', '--porcelain')
}

describe('真实 Git 交付中止', () => {
  it('新实现未提交时不算已合并，源项目已有改动必须先保护', async () => {
    const f = await completedFixture()
    try {
      userChanges(f)
      const guide = await f.service.guide(f.id)
      expect(guide.merged).toBe(false)
      expect(guide.steps.find(step => step.key === 'protect_source')?.status).toBe('ready')
      expect(guide.steps.find(step => step.key === 'commit_task')?.status).toBe('pending')
      expect(guide.steps.find(step => step.key === 'cleanup')?.status).toBe('pending')
    } finally { rmSync(f.root, { recursive: true, force: true }) }
  })

  it('放弃尚未合并的任务先恢复原已暂存、未暂存及未跟踪文件', async () => {
    const f = await completedFixture()
    try {
      const before = userChanges(f); const sourceHead = f.git('rev-parse', 'HEAD'); const workspace = f.read().executionWorkspace!
      await f.manager.protectSource(f.read())
      expect(existsSync(join(f.root, 'original.txt'))).toBe(false)
      await f.service.discard(f.id)
      expect(f.git('status', '--porcelain')).toBe(before)
      expect(readFileSync(join(f.root, 'original.txt'), 'utf8')).toBe('未暂存')
      expect(f.git('show', ':original.txt')).toBe('已暂存')
      expect(readFileSync(join(f.root, 'notes.txt'), 'utf8')).toBe('用户笔记')
      expect(f.git('rev-parse', 'HEAD')).toBe(sourceHead)
      expect(f.git('stash', 'list')).toBe('')
      expect(existsSync(workspace)).toBe(false)
      expect(f.read().resolution).toBe('discarded')
    } finally { rmSync(f.root, { recursive: true, force: true }) }
  })

  it('已经合并的任务不能再按放弃清理，仍可恢复用户改动并完成交付', async () => {
    const f = await completedFixture()
    try {
      const before = userChanges(f)
      await f.manager.protectSource(f.read()); await f.manager.commitTask(f.read()); await f.manager.mergeCommitted(f.read())
      await expect(f.service.discard(f.id)).rejects.toThrow('已合并')
      expect(existsSync(f.read().executionWorkspace!)).toBe(true)
      expect(f.git('stash', 'list')).toContain(f.id)
      await f.service.executeStep(f.id, 'restore_source')
      await f.service.executeStep(f.id, 'cleanup')
      expect(f.read().resolution).toBe('merged')
      expect(f.git('status', '--porcelain')).toBe(before)
      expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('a')
    } finally { rmSync(f.root, { recursive: true, force: true }) }
  })

  it('源改动恢复冲突时不删除任务工作区或临时保护记录', async () => {
    const f = await completedFixture()
    try {
      writeFileSync(join(f.root, '.gitignore'), '.foreman/\n原改动\n')
      await f.manager.protectSource(f.read())
      writeFileSync(join(f.root, '.gitignore'), '.foreman/\n后续编辑\n')
      await expect(f.service.discard(f.id)).rejects.toThrow()
      expect(f.read().resolution ?? 'open').toBe('open')
      expect(existsSync(f.read().executionWorkspace!)).toBe(true)
      expect(f.git('stash', 'list')).toContain(f.id)
      expect(readFileSync(join(f.root, '.gitignore'), 'utf8')).toContain('后续编辑')
    } finally { rmSync(f.root, { recursive: true, force: true }) }
  })

  it('手动保护源改动后自动合并不能跳过恢复步骤并删除工作区', async () => {
    const f = await completedFixture()
    try {
      const before = userChanges(f)
      await f.service.executeStep(f.id, 'protect_source')
      await expect(f.service.merge(f.id)).rejects.toThrow('向导')
      expect(existsSync(f.read().executionWorkspace!)).toBe(true)
      expect(f.git('stash', 'list')).toContain(f.id)
      await f.service.executeStep(f.id, 'commit_task')
      await f.service.executeStep(f.id, 'merge_branch')
      // Source HEAD may advance after delivery; the delivered task is still an ancestor.
      f.git('commit', '--allow-empty', '-m', 'later source commit')
      expect((await f.service.guide(f.id)).merged).toBe(true)
      await f.service.executeStep(f.id, 'restore_source')
      await f.service.executeStep(f.id, 'cleanup')
      expect(f.read().resolution).toBe('merged')
      expect(f.git('status', '--porcelain')).toBe(before)
    } finally { rmSync(f.root, { recursive: true, force: true }) }
  })
})
