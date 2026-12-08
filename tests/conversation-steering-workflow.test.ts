import { rmSync } from './helpers/database'
import { approvePendingInstructions } from './helpers/conversation-instructions'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { Orchestrator } from '../src/main/orchestrator'
import { approved, recoveryFixture, report, step, waitFor } from './helpers/recovery'

it('运行中询问不打断，补充要求等待旧调用退出后重做；完成后的新要求使旧证据失效并重新验证', async () => {
  const f = await recoveryFixture([step('a')])
  let release: (() => void) | undefined, implementations = 0, coordinator = 0, oldExited = false
  const settings = f.db.getSettings(); settings.execution = { maxParallelAgents: 1, agents: [] }; f.db.saveSettings(settings)
  const registry = new ExecutorRegistry([{ kind: 'codex', probe: async () => ({ installed: true, executable: 'fixture', version: 'test' }),
    cancel: id => { if (!id.startsWith('conversation:') && release) { const finish = release; release = undefined; setTimeout(() => { oldExited = true; finish() }, 100) } },
    execute: async request => {
      if (request.runId.startsWith('conversation:')) {
        const actions = [
          { type: 'delegate', title: '创建文件', objective: '创建 a.txt，内容严格等于 a', workflow: 'standard' },
          { type: 'reply' },
          { type: 'update_task', runId: f.db.listRuns()[0]?.id ?? 'pending', instructions: '保留 .gitignore 的已有内容' },
          { type: 'update_task', runId: f.db.listRuns()[0]?.id ?? 'pending', instructions: '再次检查 a.txt 不包含换行' }
        ]
        const action = actions[coordinator++]
        return { exitCode: 0, output: JSON.stringify({ message: '已收到，按当前任务状态处理。', action }) }
      }
      if (request.role === 'planner') return { exitCode: 0, output: JSON.stringify({ version: 1, summary: '创建 a', assumptions: [], risks: [], steps: [step('a')] }) }
      if (request.role === 'implementer') {
        implementations++
        if (implementations === 1) { writeFileSync(join(request.workspace, 'a.txt'), 'partial'); await new Promise<void>(resolve => { release = resolve }) }
        else { expect(oldExited).toBe(true); expect(request.prompt).toContain('保留 .gitignore 的已有内容'); writeFileSync(join(request.workspace, 'a.txt'), 'a') }
        return { exitCode: 0, output: JSON.stringify(report('a')) }
      }
      return { exitCode: 0, output: JSON.stringify(approved) }
    } }])
  const orchestrator = new Orchestrator(f.db, registry, f.manager, () => {})
  const runtime = new ConversationRuntime(f.db, registry, orchestrator)
  try {
    f.db.deleteRun(f.id)
    const id = runtime.create(f.root).conversation.id
    const send = (text: string) => runtime.send({ conversationId: id, requestId: randomUUID(), text, mode: 'auto' })
    send('开始实现')
    await waitFor(()=>runtime.get(id).turns.at(-1)?.instructionProposal?.state==='pending')
    await approvePendingInstructions(runtime,id)
    await waitFor(() => runtime.get(id).runs[0]?.status === 'awaiting_approval')
    const detail = runtime.get(id), run = detail.runs[0]
    await runtime.command({ conversationId: id, runId: run.id, revision: detail.revisions[run.id], command: { type: 'approve_plan', contract: run.contract! } })
    await waitFor(() => !!release)
    send('做到哪里了？'); await waitFor(() => runtime.get(id).turns.at(-1)?.status === 'completed')
    expect(f.db.getRunSummary(run.id)?.status).toBe('implementing'); expect(oldExited).toBe(false)
    send('补充：保留 .gitignore 的已有内容')
    await waitFor(() => runtime.get(id).turns.at(-1)?.intervention?.status === 'waiting')
    expect(oldExited).toBe(false)
    await waitFor(() => runtime.get(id).runs[0].status === 'completed')
    expect(runtime.get(id).turns[2].intervention?.status).toBe('applied')
    const firstVerifiedAt = runtime.get(id).runs[0].verification!.startedAt
    send('再次检查 a.txt 不包含换行')
    await waitFor(() => runtime.get(id).turns.at(-1)?.status === 'completed')
    await waitFor(() => runtime.get(id).runs[0].status === 'completed')
    const final = runtime.get(id)
    expect(final.runs).toHaveLength(1)
    expect(final.runs[0].verification?.status).toBe('passed')
    expect(final.runs[0].verification?.startedAt).not.toBe(firstVerifiedAt)
    expect(final.runs[0].reviewDecision?.verdict).toBe('approved')
    expect(final.runs[0].additionalInstructions).toContain('再次检查 a.txt 不包含换行')
    expect(readFileSync(join(final.runs[0].executionWorkspace!, 'a.txt'), 'utf8')).toBe('a')
    expect(implementations).toBe(3)
  } finally { runtime.shutdown(); orchestrator.shutdown(); release?.(); rmSync(f.root, { recursive: true, force: true }) }
}, 20000)

it('等待旧执行器退出时关闭应用，保留原实现检查点而不是改成 paused 阶段', async () => {
  const f = await recoveryFixture([step('a')])
  let finish: (() => void) | undefined
  const registry = new ExecutorRegistry([{ kind: 'codex', probe: async () => ({ installed: true, executable: 'fixture', version: 'test' }), cancel() {},
    execute: async () => { await new Promise<void>(resolve => { finish = resolve }); return { exitCode: 0, output: JSON.stringify(report('a')) } } }])
  const orchestrator = new Orchestrator(f.db, registry, f.manager, () => {})
  try {
    orchestrator.approve(f.id)
    await waitFor(() => !!finish)
    const pausing = orchestrator.pause(f.id)
    await waitFor(() => f.db.getRunSummary(f.id)?.status === 'paused')
    orchestrator.shutdown()
    expect(f.db.getRunSummary(f.id)?.checkpointPhase).toBe('implementing')
    finish!(); await pausing
    await waitFor(() => !orchestrator.isExecuting(f.id))
    expect(f.db.getRunSummary(f.id)?.checkpointPhase).toBe('implementing')
  } finally { finish?.(); orchestrator.shutdown(); rmSync(f.root, { recursive: true, force: true }) }
}, 20000)
