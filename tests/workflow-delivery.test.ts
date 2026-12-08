import { rmSync } from './helpers/database'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDatabase } from './helpers/database'
import { GitWorktreeManager } from '../src/main/workspace/git-worktree'
import { Orchestrator } from '../src/main/orchestrator'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { DeliveryService } from '../src/main/delivery'
import type { AgentExecutor, ExecuteRequest } from '../src/main/executors/types'
import { waitFor } from './helpers/recovery'

const roots: string[] = []
afterEach(() => { roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })) })

describe('task workflow delivery', () => {
  it.each(['quick', 'standard', 'strict'] as const)('%s 完成真实文件验证、审核返工、数据库重开与 Git 交付，并保留返工经验', async workflow => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'foreman-workflow-'))); roots.push(root)
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git('init'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid')
    writeFileSync(join(root, '.gitignore'), '.foreman/\n'); git('add', '.'); git('commit', '-m', 'baseline')
    mkdirSync(join(root, '.foreman'))
    const path = join(root, '.foreman', 'runtime.sqlite')
    const db = new ForemanDatabase(path, root)
    const settings = db.getSettings()
    settings.approvals.planner = { autoApprove: true, minConfidence: 0 }
    settings.verification.commands = ['node -e "if(require(\'node:fs\').readFileSync(\'answer.txt\',\'utf8\')!==\'done\')process.exit(1)"']
    db.saveSettings(settings)
    const calls: ExecuteRequest[] = []
    let implementations = 0
    const executor: AgentExecutor = {
      kind: 'codex', probe: async () => ({ installed: true, executable: 'fixture', version: 'test' }), cancel() {},
      async execute(request) {
        calls.push(request)
        if (request.role === 'planner') return { exitCode: 0, output: JSON.stringify({ version: 1, summary: '写入文件和 guard', assumptions: [], risks: [], confidence: 1,
          steps: [{ id: 'files', title: '写入文件', description: '实现目标', acceptanceCriteria: ['answer.txt 为 done', 'guard.txt 存在'], files: ['answer.txt', 'guard.txt'], verificationCommands: [], status: 'pending' }] }) }
        if (request.role === 'implementer') {
          writeFileSync(join(request.workspace, 'answer.txt'), 'done')
          if (++implementations > 1) writeFileSync(join(request.workspace, 'guard.txt'), 'guard')
          return { exitCode: 0, output: JSON.stringify({ summary: '已实现', filesChanged: ['answer.txt', ...(implementations > 1 ? ['guard.txt'] : [])], commandsRun: [], unresolved: [] }) }
        }
        expect(readFileSync(join(request.workspace, 'answer.txt'), 'utf8')).toBe('done')
        const guarded = existsSync(join(request.workspace, 'guard.txt'))
        return { exitCode: 0, output: JSON.stringify({ verdict: guarded ? 'approved' : 'changes_requested', summary: guarded ? '通过' : '缺少 guard', confidence: .98,
          findings: guarded ? [] : [{ severity: 'major', title: '保留 guard 文件', evidence: 'guard.txt 尚未创建', requiredChange: '创建 guard.txt 并保留相关检查' }] }) }
      }
    }
    const manager = new GitWorktreeManager(join(root, 'unused'))
    const orchestrator = new Orchestrator(db, new ExecutorRegistry([executor]), manager, () => {})
    const run = orchestrator.start({ title: '文件交付', objective: '创建 answer.txt 内容 done，并创建 guard.txt', workspace: root, workflow })
    for (let gate = 0; gate < 5; gate++) {
      await waitFor(() => ['awaiting_approval', 'awaiting_review_approval', 'completed', 'failed'].includes(db.getRun(run.id)!.run.status))
      const current = db.getRun(run.id)!.run
      expect(current.status, current.error).not.toBe('failed')
      if (current.status === 'completed') break
      expect(workflow).toBe('strict')
      if (current.status === 'awaiting_approval') await orchestrator.command(run.id, { type: 'approve_plan', contract: current.contract! })
      else if (current.reviewDecision?.verdict === 'changes_requested') await orchestrator.command(run.id, { type: 'request_changes', feedback: '补齐 guard.txt' })
      else await orchestrator.command(run.id, { type: 'approve_review' })
    }
    const reopened = new ForemanDatabase(path, root)
    const done = reopened.getRun(run.id)!.run
    expect(done).toMatchObject({ status: 'completed', workflow, verification: { status: 'passed' }, reviewDecision: { findings: [] } })
    expect(done.reviewHistory?.map(record => record.decision.verdict)).toEqual(['changes_requested', 'approved'])
    expect(calls.filter(call => call.role === 'planner')).toHaveLength(workflow === 'quick' ? 0 : 1)
    expect(done.stageMetrics?.filter(metric => metric.stage === 'verifier')).toHaveLength(2)
    expect(reopened.listMemories()).toEqual([])
    const delivery = new DeliveryService(reopened, manager, () => {})
    const sourceHead = git('rev-parse', 'HEAD')
    writeFileSync(join(done.executionWorkspace!, 'answer.txt'), 'unverified edit')
    await expect(delivery.merge(run.id)).rejects.toThrow('变化')
    expect(git('rev-parse', 'HEAD')).toBe(sourceHead)
    expect(reopened.getRun(run.id)?.run.resolution).toBe('open')
    writeFileSync(join(done.executionWorkspace!, 'answer.txt'), 'done')
    await manager.commitTask(done)
    writeFileSync(join(done.executionWorkspace!, 'guard.txt'), 'another unverified edit')
    await expect(delivery.executeStep(run.id, 'merge_branch')).rejects.toThrow('变化')
    expect(git('rev-parse', 'HEAD')).toBe(sourceHead)
    writeFileSync(join(done.executionWorkspace!, 'guard.txt'), 'guard')
    await delivery.merge(run.id)
    expect(readFileSync(join(root, 'answer.txt'), 'utf8')).toBe('done')
    expect(readFileSync(join(root, 'guard.txt'), 'utf8')).toBe('guard')
    expect(git('status', '--porcelain')).toBe('')
    expect(reopened.listMemories()).toHaveLength(1)
    expect(reopened.listMemories()[0]).toMatchObject({ status: 'candidate', sourceRunId: run.id, sourceCommit: git('rev-parse', 'HEAD') })
    expect(reopened.listMemories()[0].content).toContain('保留 guard 文件')
  }, 20_000)
})
