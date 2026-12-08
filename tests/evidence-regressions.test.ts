import { rmSync } from './helpers/database'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForemanDatabase } from './helpers/database'
import { GoalRuntime } from '../src/main/goals/goal-runtime'
import { Orchestrator } from '../src/main/orchestrator'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { GitWorktreeManager } from '../src/main/workspace/git-worktree'
import { LocalVerificationModule } from '../src/main/verification/local-verification'
import { DeliveryService } from '../src/main/delivery'

const roots: string[] = []
const git = (root: string, ...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'foreman-evidence-regression-')); roots.push(root)
  git(root, 'init', '-q'); git(root, 'config', 'user.name', 'Foreman Test'); git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'commit.gpgSign', 'false'); git(root, 'config', 'core.hooksPath', '/dev/null'); git(root, 'config', 'core.quotePath', 'true')
  writeFileSync(join(root, 'README.md'), 'baseline\n'); writeFileSync(join(root, '说明.md'), 'before\n')
  writeFileSync(join(root, 'image.dat'), Buffer.from([0, 1, 2, 3])); writeFileSync(join(root, 'old.txt'), 'rename me\n')
  git(root, 'add', '.'); git(root, 'commit', '-qm', 'baseline'); return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('goal evidence follows actual workspace contents', () => {
  it.each(['modified', 'staged', 'staged-only', 'untracked', 'final-audit'] as const)('invalidates prior evidence after a %s content change with unchanged Git status', async mode => {
    const root = repo(), file = mode === 'untracked' ? 'notes.txt' : 'README.md'
    writeFileSync(join(root, file), 'external A\n')
    if (mode === 'staged' || mode === 'staged-only') git(root, 'add', file)
    if (mode === 'staged-only') writeFileSync(join(root, file), 'working contents stay unchanged\n')
    const db = new ForemanDatabase(':memory:', root), manager = new GitWorktreeManager(join(root, 'worktrees'))
    const orchestrator = new Orchestrator(db, new ExecutorRegistry([]), manager, () => {})
    const start = vi.spyOn(orchestrator, 'startStored').mockImplementation(id => db.getRun(id)!.run)
    const runtime = new GoalRuntime(db, orchestrator, new DeliveryService(db, manager, () => {}))
    const created = await runtime.create({ workspace: root, title: 'goal', objective: 'two stages', successCriteria: mode === 'final-audit' ? ['first'] : ['first', 'second'], constraints: [], priority: 50, maxIterations: 20, maxTaskAttempts: 2 })
    db.updateGoalTask(created.tasks[0].id, { status: 'completed', evidence: { runId: created.tasks[0].runId!, merged: true, verificationStatus: 'passed', reviewerVerdict: 'approved' } })
    db.updateGoal(created.goal.id, { status: 'active', currentTaskId: undefined }); start.mockClear()
    const before = git(root, 'status', '--porcelain=v1', '-z'), index = readFileSync(join(root, '.git/index'))
    writeFileSync(join(root, file), 'external B, different contents\n')
    if (mode === 'staged' || mode === 'staged-only') git(root, 'add', file)
    if (mode === 'staged-only') writeFileSync(join(root, file), 'working contents stay unchanged\n')
    const expectedIndex = mode === 'staged' || mode === 'staged-only' ? readFileSync(join(root, '.git/index')) : index
    expect(git(root, 'status', '--porcelain=v1', '-z')).toBe(before)
    await runtime.tick(created.goal.id)
    expect(runtime.get(created.goal.id)?.goal.status).toBe('paused')
    expect(runtime.get(created.goal.id)?.tasks[0].status).toBe('invalidated')
    expect(start).not.toHaveBeenCalled()
    expect(readFileSync(join(root, '.git/index'))).toEqual(expectedIndex)
  })
})

describe('delivery preserves the complete file evidence', () => {
  it.each(['unicode', 'binary', 'rename'] as const)('keeps %s paths and invalidates related project knowledge after real Git delivery', async mode => {
    const root = repo(), db = new ForemanDatabase(':memory:', root), manager = new GitWorktreeManager(join(root, 'worktrees'))
    const settings = db.getSettings(); settings.memory.enabled = true; db.saveSettings(settings)
    const created = db.createRun({ workspace: root, title: mode, objective: 'deliver one change' }), prepared = await manager.prepare(created)
    db.updateRun(created.id, { executionWorkspace: prepared.path, branch: prepared.branch, baseCommit: prepared.baseCommit, isolated: true })
    const path = mode === 'unicode' ? '说明.md' : mode === 'binary' ? 'image.dat' : 'renamed.txt'
    const source = mode === 'rename' ? 'old.txt' : path
    const memory = db.createMemory({ workspace: root, kind: 'fact', title: 'old evidence', content: 'outdated implementation', confidence: 1, status: 'approved', sourceCommit: prepared.baseCommit, sourceFiles: [source] })
    if (mode === 'unicode') writeFileSync(join(prepared.path, path), 'after\n')
    else if (mode === 'binary') writeFileSync(join(prepared.path, path), Buffer.from([0, 5, 6, 7]))
    else git(prepared.path, 'mv', source, path)
    const verification = await new LocalVerificationModule().verify(prepared.path, { enabled: true, commands: ['node -e "process.exit(0)"'], timeoutSeconds: 5, stopOnFailure: true })
    db.updateRun(created.id, { status: 'completed', implementationReport: { summary: 'done', filesChanged: [path], commandsRun: [], unresolved: [] }, reviewDecision: { verdict: 'approved', summary: 'approved', findings: [], confidence: 1 }, verification })
    const delivered = await new DeliveryService(db, manager, () => {}).merge(created.id)
    expect(delivered.resolution).toBe('merged'); expect(existsSync(join(root, path))).toBe(true)
    expect(delivered.deliveryEvidence?.changedFiles).toContain(path)
    if (mode === 'rename') expect(delivered.deliveryEvidence?.changedFiles).toContain(source)
    expect(db.getMemory(memory.id)?.status).toBe('needs_revalidation')
  })
})
