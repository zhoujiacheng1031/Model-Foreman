import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { ForemanDatabase } from '../src/main/storage/database'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ExecutorRegistry } from '../src/main/executors/registry'
import type { ExecuteRequest } from '../src/main/executors/types'
import type { RunCommand, RunStatus } from '../src/shared/contracts'
import { step, waitFor } from './helpers/recovery'

function fixture(status: RunStatus = 'implementing', waitMs = 1000) {
  const db = new ForemanDatabase(':memory:', '/repo')
  const conversation = db.createConversation('/repo')
  const initial = db.beginConversationTurn({ conversationId: conversation.id, requestId: randomUUID(), text: '开始实施', mode: 'auto' }).turn
  const run = db.delegateConversationTurn(initial.id, { workspace: '/repo', title: '原任务', objective: '保持接口兼容' }, '已委派')
  db.updateConversationTurn(initial.id, { status: 'completed' }, ['delegating'])
  db.updateRun(run.id, { status, contract: { version: 1, summary: '原计划', assumptions: [], risks: [], steps: [step('a')] }, checkpointPhase: 'implementing' })
  let executing = false
  const execute = vi.fn(async (_request: ExecuteRequest) => ({ exitCode: 0, output: JSON.stringify({ message: '已收到', action: { type: 'reply' } }) }))
  const registry = new ExecutorRegistry([{ kind: 'codex', probe: async () => ({ installed: true, executable: 'fixture', version: 'test' }), execute, cancel() {} }])
  const runner = { startStored: vi.fn(() => db.getRunSummary(run.id)!), isExecuting: () => executing,
    command: vi.fn(async (id: string, command: RunCommand) => {
      const current = db.getRunSummary(id)!
      if (command.type === 'pause') db.updateRun(id, { status: 'paused', checkpointPhase: current.status })
      else if (command.type === 'resume') {
        if (executing) throw Error('旧执行器仍在运行')
        db.updateRun(id, { status: current.checkpointPhase === 'awaiting_approval' && !command.instructions ? 'awaiting_approval' : 'queued',
          additionalInstructions: [current.additionalInstructions,command.instructions].filter(Boolean).join('\n\n') })
      } else if (command.type === 'replan' || command.type === 'request_changes') db.updateRun(id, { status: 'queued', additionalInstructions: [current.additionalInstructions,command.feedback].filter(Boolean).join('\n\n') })
      return db.getRunSummary(id)!
    }), supplement: vi.fn((id: string, instructions: string) => { db.invalidateRunEvidence(id, true); db.updateRun(id, { status: 'queued', additionalInstructions: instructions }); return db.getRunSummary(id)! }) }
  const runtime = new ConversationRuntime(db, registry, runner, undefined, undefined, undefined, waitMs)
  const input = (text: string, mode: 'auto' | 'discuss' = 'auto', targetRunId?: string) => ({ conversationId: conversation.id, requestId: randomUUID(), text, mode, targetRunId })
  const act = (type: string, instructions?: string, runId = run.id) => execute.mockResolvedValue({ exitCode: 0, output: JSON.stringify({ message: '已收到，准备处理', action: { type, runId, ...(instructions ? { instructions } : {}) } }) })
  const settled = async () => { await waitFor(() => runtime.get(conversation.id).turns.every(turn => !['thinking','delegating'].includes(turn.status))); return runtime.get(conversation.id) }
  return { db, runtime, runner, execute, registry, id: conversation.id, runId: run.id, initial, input, act, settled, setExecuting: (value: boolean) => { executing = value } }
}

describe('统一输入框中的任务控制', () => {
  it('进度询问不暂停任务、不追加指令、不创建第二个任务', async () => {
    const f = fixture(); f.runtime.send(f.input('做到哪里了？'))
    await f.settled()
    expect(f.runner.command).not.toHaveBeenCalled()
    expect(f.db.getRunSummary(f.runId)?.status).toBe('implementing')
    expect(f.db.listRuns()).toHaveLength(1)
  })
  it('补充执行中的任务先暂停等待退出，再应用到原任务；重复发送只应用一次', async () => {
    const f = fixture(); f.setExecuting(true); f.act('update_task', '不得修改数据库')
    const input = f.input('兼容旧接口，不得修改数据库')
    f.runtime.send(input)
    await waitFor(() => f.db.getRunSummary(f.runId)?.status === 'paused')
    expect(f.runtime.get(f.id).turns.at(-1)?.intervention?.status).toBe('waiting')
    expect(f.runner.command).toHaveBeenCalledTimes(1)
    f.setExecuting(false); const detail = await f.settled(); f.runtime.send(input)
    expect(detail.turns.at(-1)?.intervention?.status).toBe('applied')
    expect(f.db.getRunSummary(f.runId)?.additionalInstructions).toContain('不得修改数据库')
    expect(f.runner.command.mock.calls.map(call => call[1].type)).toEqual(['pause','resume'])
    expect(detail.runs).toHaveLength(1)
  })
  it('自然语言暂停和继续保留原批准点，不批准计划或创建任务', async () => {
    const f = fixture('awaiting_approval'); f.act('pause_task'); f.runtime.send(f.input('暂停一下')); await f.settled()
    f.act('resume_task'); f.runtime.send(f.input('继续')); await f.settled()
    expect(f.db.getRunSummary(f.runId)?.status).toBe('awaiting_approval')
    expect(f.runner.command.mock.calls.map(call => call[1].type)).toEqual(['pause','resume'])
    expect(f.db.listRuns()).toHaveLength(1)
  })
  it.each(['pause_task','resume_task','update_task'])('仅讨论模式由宿主阻止 %s', async type => {
    const f = fixture(); f.act(type, type === 'update_task' ? '新要求' : undefined)
    f.runtime.send(f.input('先讨论该操作', 'discuss')); const detail = await f.settled()
    expect(detail.turns.at(-1)?.status).toBe('failed')
    expect(f.runner.command).not.toHaveBeenCalled()
    expect(f.db.getRunSummary(f.runId)?.status).toBe('implementing')
  })
  it('不能控制其他对话的任务，显式任务目标也不能被模型替换', async () => {
    const f = fixture(); f.act('pause_task', undefined, randomUUID()); f.runtime.send(f.input('暂停原任务', 'auto', f.runId))
    expect((await f.settled()).turns.at(-1)?.error).toContain('任务目标')
    expect(f.runner.command).not.toHaveBeenCalled()
    expect(() => f.runtime.send(f.input('暂停', 'auto', randomUUID()))).toThrow('不属于')
  })
  it('有多个未交付任务时必须明确选择目标，模型不能自行选一个', async () => {
    const f = fixture(); f.db.updateRun(f.runId, { resolution: 'merged' })
    const other = f.db.beginConversationTurn(f.input('另一个任务')).turn
    f.db.delegateConversationTurn(other.id, { workspace: '/repo', title: '第二个', objective: '独立工作' }, '委派')
    f.db.updateConversationTurn(other.id, { status: 'completed' }, ['delegating']); f.db.updateRun(f.runId, { resolution: 'open' })
    f.act('pause_task'); f.runtime.send(f.input('暂停一下')); expect((await f.settled()).turns.at(-1)?.error).toContain('任务目标')
    f.runtime.send(f.input('暂停第一个任务', 'auto', f.runId)); await f.settled()
    expect(f.runner.command).toHaveBeenCalledTimes(1)
  })
  it('模型返回前计划或约束已变化时不应用旧操作', async () => {
    const f = fixture(); let finish!: (value: { exitCode: number; output: string }) => void
    f.execute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    f.runtime.send(f.input('增加新要求'))
    await waitFor(() => f.execute.mock.calls.length === 1)
    f.db.updateRun(f.runId, { additionalInstructions: '用户已在任务详情改过要求' })
    finish({ exitCode: 0, output: JSON.stringify({ message: '准备处理', action: { type: 'update_task', runId: f.runId, instructions: '旧要求' } }) })
    expect((await f.settled()).turns.at(-1)?.error).toContain('已变化')
    expect(f.runner.command).not.toHaveBeenCalled()
  })
  it('等待退出超时会保留要求与暂停状态，明确继续后只应用一次', async () => {
    const f = fixture('implementing', 20); f.setExecuting(true); f.act('update_task', '保留兼容接口')
    f.runtime.send(f.input('补充兼容约束')); const waiting = await f.settled()
    expect(waiting.turns.at(-1)?.intervention?.status).toBe('waiting')
    expect(f.db.getRunSummary(f.runId)?.additionalInstructions).toBeUndefined()
    f.setExecuting(false); f.act('resume_task'); f.runtime.send(f.input('继续')); const applied = await f.settled()
    expect(applied.turns[1].intervention?.status).toBe('applied')
    expect(f.db.getRunSummary(f.runId)?.additionalInstructions).toBe('保留兼容接口')
    expect(f.runner.command.mock.calls.filter(call => call[1].type === 'resume')).toHaveLength(1)
  })
  it('退出期间不恢复任务，重启保留补充要求，明确继续后恢复', async () => {
    const f = fixture(); f.setExecuting(true); f.act('update_task', '保留本地文件')
    f.runtime.send(f.input('补充要求'))
    await waitFor(() => f.db.getRunSummary(f.runId)?.status === 'paused')
    f.runtime.shutdown(); await f.settled(); f.db.recoverConversationTurns()
    expect(f.db.getRunSummary(f.runId)?.status).toBe('paused')
    expect(f.runner.command).toHaveBeenCalledTimes(1)
    f.setExecuting(false)
    const next = new ConversationRuntime(f.db, f.registry, f.runner)
    f.act('resume_task'); next.send(f.input('继续'))
    await waitFor(() => next.get(f.id).turns.at(-1)?.status === 'completed')
    expect(f.db.getRunSummary(f.runId)?.additionalInstructions).toBe('保留本地文件')
    expect(next.get(f.id).turns[1].intervention?.status).toBe('applied')
  })
  it('等待批准时“继续”不能代替批准，取消后的任务也不能自动恢复', async () => {
    for (const status of ['awaiting_approval','cancelled'] as const) {
      const f = fixture(status); f.act('resume_task'); f.runtime.send(f.input('继续')); const detail = await f.settled()
      expect(detail.turns.at(-1)?.intervention?.status).toBe('blocked')
      expect(f.runner.command).not.toHaveBeenCalled()
    }
  })
  it('已完成待交付任务收到新要求后重新实现，旧验证证据不继续使用', async () => {
    const f = fixture('completed'); f.act('update_task', '新增验收要求')
    f.runtime.send(f.input('补充一个验收条件')); const detail = await f.settled()
    expect(f.runner.supplement).toHaveBeenCalledWith(f.runId, '新增验收要求')
    expect(detail.turns.at(-1)?.intervention?.status).toBe('applied')
    expect(f.db.getRunSummary(f.runId)?.status).toBe('queued')
  })
  it('要求已写入但回执未保存就退出时，继续不会再次追加同一要求', async () => {
    const f = fixture('paused')
    const { turn } = f.db.beginConversationTurn(f.input('保留旧接口'))
    f.db.updateConversationTurn(turn.id, { status: 'delegating', intervention: { type: 'update_task', runId: f.runId, instructions: '保留旧接口', status: 'waiting', message: '等待应用' } }, ['thinking'])
    f.db.updateRun(f.runId, { additionalInstructions: '保留旧接口' })
    f.db.recoverConversationTurns()
    f.act('resume_task'); f.runtime.send(f.input('继续')); const detail = await f.settled()
    expect(f.runner.command.mock.calls.at(-1)?.[1]).toEqual({ type: 'resume', instructions: undefined })
    expect(f.db.getRunSummary(f.runId)?.additionalInstructions).toBe('保留旧接口')
    expect(detail.turns[1].intervention?.status).toBe('applied')
  })
  it('从任务卡恢复也会携带待应用的要求，不能丢失统一输入框的补充', async () => {
    const f = fixture('implementing', 20); f.setExecuting(true); f.act('update_task', '保留原有用户数据')
    f.runtime.send(f.input('补充要求')); await f.settled(); f.setExecuting(false)
    const detail = f.runtime.get(f.id)
    await f.runtime.command({ conversationId: f.id, runId: f.runId, revision: detail.revisions[f.runId], command: { type: 'resume' } })
    expect(f.db.getRunSummary(f.runId)?.additionalInstructions).toBe('保留原有用户数据')
    expect(f.runtime.get(f.id).turns[1].intervention?.status).toBe('applied')
  })
})
