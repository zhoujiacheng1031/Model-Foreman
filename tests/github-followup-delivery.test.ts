import { rmSync } from './helpers/database'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { GitHubFollowupRuntime } from '../src/main/github-followup'
import { Orchestrator } from '../src/main/orchestrator'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { RepositoryService } from '../src/main/repository'
import { DeliveryService } from '../src/main/delivery'
import type { GitHubDeliveryStatus } from '../src/shared/contracts'
import { approved, recoveryFixture, report, step, waitFor } from './helpers/recovery'

it('自动跟进贯通真实 Git 规划、验证、审核、交付和后续 CI，不执行远端写入', async () => {
  const f = await recoveryFixture([step('a')])
  try {
    f.db.deleteRun(f.id)
    f.git('remote', 'add', 'origin', 'https://github.com/acme/repo.git')
    const repository = new RepositoryService()
    const original = await repository.inspect(f.root)
    let feedback: GitHubDeliveryStatus = { available: true, authenticated: true, repository: 'acme/repo', remoteHead: original.fullHead, polledAt: '', errors: [], message: 'ready',
      workflowRuns: [{ id: 1, workflowName: 'test', title: 'test', branch: original.branch!, headCommit: original.fullHead, status: 'completed', conclusion: 'failure', event: 'push', url: 'https://github.com/acme/repo/actions/runs/1', updatedAt: '' }] }
    const calls: string[] = []
    const orchestrator = new Orchestrator(f.db, new ExecutorRegistry([{ kind: 'codex', probe: async () => ({ installed: true, executable: 'fixture', version: 'test' }), cancel() {},
      execute: async request => {
        calls.push(request.role)
        if (request.role === 'implementer') writeFileSync(join(request.workspace, 'a.txt'), 'a')
        const output = request.role === 'planner' ? { version: 1, summary: '修复 CI', assumptions: [], risks: [], steps: [step('a')] } : request.role === 'reviewer' ? approved : report('a')
        return { exitCode: 0, output: JSON.stringify(output) }
      } }]), f.manager, () => {})
    const source = { inspect: (workspace: string) => repository.inspect(workspace), inspectGitHubDelivery: async () => feedback, readGitHubRepairFeedback: async () => feedback }
    const runtime = new GitHubFollowupRuntime(f.db, source, orchestrator)
    const watch = await runtime.start(f.root, 2); const id = watch.runId!
    await waitFor(() => f.db.getRun(id)?.run.status === 'awaiting_approval')
    await orchestrator.command(id, { type: 'approve_plan', contract: f.db.getRun(id)!.run.contract! })
    await waitFor(() => f.db.getRun(id)?.run.status === 'completed')
    await runtime.tick(f.root)
    expect(runtime.get(f.root)?.status).toBe('awaiting_delivery')
    const merged = await new DeliveryService(f.db, f.manager, () => {}).merge(id)
    expect(merged.verification?.status).toBe('passed')
    expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('a')
    await runtime.tick(f.root)
    expect(runtime.get(f.root)?.status).toBe('awaiting_push')
    const head = f.git('rev-parse', 'HEAD')
    feedback = { ...feedback, remoteHead: head, workflowRuns: [{ ...feedback.workflowRuns[0], id: 2, headCommit: head, conclusion: 'success' }] }
    await runtime.tick(f.root)
    expect(runtime.get(f.root)?.status).toBe('passed')
    expect(calls).toEqual(['planner','implementer','reviewer'])
    expect(f.db.listRuns()).toHaveLength(1)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
}, 20_000)
