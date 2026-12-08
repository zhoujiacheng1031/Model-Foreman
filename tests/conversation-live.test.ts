import { rmSync } from './helpers/database'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { CodexExecutor } from '../src/main/executors/codex'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { Orchestrator } from '../src/main/orchestrator'
import { recoveryFixture, step, waitFor } from './helpers/recovery'
import { approvePendingInstructions } from './helpers/conversation-instructions'
import { DeliveryService } from '../src/main/delivery'
import { whenProcessTreesStopped } from '../src/main/executors/process-tree'

it.skipIf(process.env.FOREMAN_CONVERSATION_LIVE !== '1')('真实主模型从讨论到委派，批准后完成实现、独立验证和审核', async () => {
  const f = await recoveryFixture([step('a')])
  const model = process.env.FOREMAN_CONVERSATION_MODEL || 'gpt-6.1-sol'
  const registry = new ExecutorRegistry([new CodexExecutor()])
  const orchestrator = new Orchestrator(f.db, registry, f.manager, () => {})
  const streamFrames: string[] = []
  const runtime = new ConversationRuntime(f.db, registry, orchestrator, undefined, undefined, event => streamFrames.push(event.text))
  try {
    f.db.deleteRun(f.id)
    for (const role of ['planner','implementer','reviewer'] as const) Object.assign(f.settings.roles[role], { executor: 'codex', model, effort: 'low' })
    f.settings.execution = { maxParallelAgents: 1, agents: [] }
    f.settings.approvals = { planner: { autoApprove: false, minConfidence: .9 }, reviewer: { autoApprove: false, minConfidence: .9 } }
    f.db.saveSettings(f.settings)
    const id = runtime.create(f.root).conversation.id
    runtime.send({ conversationId: id, requestId: randomUUID(), text: '只讨论这个验收目标：新建 a.txt，UTF-8 内容严格等于单个字符 a，无换行；保持其他文件不变。请确认理解，先不要执行。', mode: 'discuss' })
    await waitFor(() => runtime.get(id).turns[0]?.status !== 'thinking', 90000)
    expect(runtime.get(id).turns[0].status).toBe('completed')
    expect(runtime.get(id).runs).toHaveLength(0)
    runtime.send({ conversationId: id, requestId: randomUUID(), text: '现在开始实施刚才确认的目标，并运行本地验证。请委派 standard 任务。', mode: 'auto' })
    await waitFor(() => runtime.get(id).turns.at(-1)?.instructionProposal?.state === 'pending' || runtime.get(id).turns.at(-1)?.status === 'failed', 120000)
    expect(runtime.get(id).runs).toHaveLength(0)
    expect(runtime.get(id).turns.at(-1)?.instructionProposal?.state).toBe('pending')
    await approvePendingInstructions(runtime, id)
    await waitFor(() => ['awaiting_approval','failed'].includes(runtime.get(id).runs[0]?.status ?? '') || runtime.get(id).turns[1]?.status === 'failed', 120000)
    if (process.env.FOREMAN_CONVERSATION_STEERING === '1') {
      const send = (text: string) => runtime.send({ conversationId: id, requestId: randomUUID(), text, mode: 'auto' })
      send('暂停这个任务，保留计划和工作区。')
      await waitFor(() => runtime.get(id).turns.at(-1)?.status !== 'thinking' && runtime.get(id).turns.at(-1)?.status !== 'delegating', 90000)
      expect(runtime.get(id).runs[0].status).toBe('paused')
      send('继续原任务；仍然保留人工计划批准点，不要批准或新建任务。')
      await waitFor(() => runtime.get(id).turns.at(-1)?.status === 'completed' || runtime.get(id).turns.at(-1)?.status === 'failed', 90000)
      expect(runtime.get(id).runs[0].status).toBe('awaiting_approval')
      send('现在做到哪里了？只说明当前状态，不改变任务。')
      await waitFor(() => ['completed','failed'].includes(runtime.get(id).turns.at(-1)?.status ?? ''), 90000)
      expect(runtime.get(id).runs[0].status).toBe('awaiting_approval')
      send('补充原任务要求：必须保留 .gitignore 的已有内容。请记录这个约束并重新规划，继续等待人工批准。')
      await waitFor(() => ['completed','failed'].includes(runtime.get(id).turns.at(-1)?.status ?? ''), 90000)
      expect(runtime.get(id).turns.at(-1)?.intervention?.status).toBe('applied')
      await waitFor(() => ['awaiting_approval','failed'].includes(runtime.get(id).runs[0].status), 90000)
      expect(runtime.get(id).runs[0].status).toBe('awaiting_approval')
      expect(runtime.get(id).runs[0].additionalInstructions).toContain('.gitignore')
      expect(runtime.get(id).runs).toHaveLength(1)
    }
    const detail = runtime.get(id), run = detail.runs[0]
    expect(run?.status, JSON.stringify(detail.turns)).toBe('awaiting_approval')
    await runtime.command({ conversationId: id, runId: run.id, revision: detail.revisions[run.id], command: { type: 'approve_plan', contract: run.contract! } })
    await waitFor(() => ['completed','failed','awaiting_review_approval'].includes(runtime.get(id).runs[0].status), 180000)
    const completed = runtime.get(id), result = completed.runs[0]
    expect(result.verification?.status, result.error).toBe('passed')
    expect(result.reviewDecision?.verdict).toBe('approved')
    expect(result.status).toBe('awaiting_review_approval')
    await runtime.command({ conversationId: id, runId: result.id, revision: completed.revisions[result.id], command: { type: 'approve_review' } })
    expect(readFileSync(join(result.executionWorkspace!, 'a.txt'), 'utf8')).toBe('a')
    const merged = await new DeliveryService(f.db, f.manager, () => {}).merge(result.id)
    expect(merged.resolution).toBe('merged')
    expect(merged.deliveryEvidence?.changedFiles).toEqual(['a.txt'])
    expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('a')
    expect(f.git('status', '--porcelain')).toBe('')
    const report = { status: 'passed', model, platform: process.platform, verifiedAt: new Date().toISOString(), realModel: true, steering: process.env.FOREMAN_CONVERSATION_STEERING === '1', publicStreamFrames: streamFrames.length, discussionTurns: 1, delegatedRuns: completed.runs.length, instructionsConfirmedBeforeTaskCreation: true, approval: 'explicit-test-user-action', verification: result.verification?.status, review: result.reviewDecision?.verdict, resolution: merged.resolution, changedFiles: merged.deliveryEvidence?.changedFiles, file: 'a.txt', content: 'a', remoteWrites: 0 }
    if (process.env.FOREMAN_CONVERSATION_REPORT) writeFileSync(process.env.FOREMAN_CONVERSATION_REPORT, JSON.stringify(report, null, 2))
  } finally { runtime.shutdown(); orchestrator.shutdown(); await whenProcessTreesStopped(); rmSync(f.root, { recursive: true, force: true }) }
}, 420000)
