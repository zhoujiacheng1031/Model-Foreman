import { rmSync } from './helpers/database'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { Orchestrator } from '../src/main/orchestrator'
import { approved, recoveryFixture, report, step, waitFor } from './helpers/recovery'
import { approvePendingInstructions } from './helpers/conversation-instructions'

it('主对话委派贯通真实 Git、计划批准、独立验证与审核，结果回到原对话', async () => {
  const f = await recoveryFixture([step('a')])
  try {
    f.db.deleteRun(f.id)
    const roles: string[] = []
    const registry = new ExecutorRegistry([{ kind: 'codex', probe: async () => ({ installed: true, executable: 'fixture', version: 'test' }), cancel() {}, execute: async request => {
      const coordinator = request.runId.startsWith('conversation:'); roles.push(coordinator ? 'coordinator' : request.role)
      if (request.role === 'implementer') writeFileSync(join(request.workspace, 'a.txt'), 'a')
      const output = coordinator ? { message: '将实现约定文件并验证。', action: { type: 'delegate', title: '实现文件', objective: '创建 a.txt，内容严格等于 a', workflow: 'standard' } }
        : request.role === 'planner' ? { version: 1, summary: '创建文件', assumptions: [], risks: [], steps: [step('a')] } : request.role === 'reviewer' ? approved : report('a')
      return { exitCode: 0, output: JSON.stringify(output) }
    } }])
    const runtime = new ConversationRuntime(f.db, registry, new Orchestrator(f.db, registry, f.manager, () => {}))
    const id = runtime.create(f.root).conversation.id
    runtime.send({ conversationId: id, requestId: randomUUID(), text: '开始创建 a.txt，内容严格等于 a 并验证', mode: 'auto' })
    await waitFor(()=>runtime.get(id).turns[0]?.instructionProposal?.state==='pending')
    expect(runtime.get(id).runs).toHaveLength(0)
    await approvePendingInstructions(runtime,id)
    await waitFor(() => runtime.get(id).runs[0]?.status === 'awaiting_approval')
    const pending = runtime.get(id), run = pending.runs[0]
    await runtime.command({ conversationId: id, runId: run.id, revision: pending.revisions[run.id], command: { type: 'approve_plan', contract: run.contract! } })
    await waitFor(() => runtime.get(id).runs[0]?.status === 'completed')
    const completed = runtime.get(id)
    expect(completed.turns[0].runId).toBe(run.id)
    expect(completed.runs[0].verification?.status).toBe('passed')
    expect(completed.runs[0].reviewDecision?.verdict).toBe('approved')
    expect(completed.runs[0].resolution ?? 'open').toBe('open')
    expect(readFileSync(join(completed.runs[0].executionWorkspace!, 'a.txt'), 'utf8')).toBe('a')
    expect(roles).toEqual(['coordinator','planner','implementer','reviewer'])
  } finally { rmSync(f.root, { recursive: true, force: true }) }
}, 20000)
