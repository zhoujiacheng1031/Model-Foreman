import { rmSync } from './helpers/database'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ForemanDatabase } from './helpers/database'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ExecutorRegistry } from '../src/main/executors/registry'
import type { ExecuteRequest } from '../src/main/executors/types'
import type { ConversationMessageInput } from '../src/shared/conversations'
import { step, waitFor } from './helpers/recovery'
import { approvePendingInstructions } from './helpers/conversation-instructions'

const reply = { message: '可以先梳理需求，保留现有接口。', action: { type: 'reply' } }
const delegate = { message: '我会委派执行者实现登录修复，并运行验证。', action: { type: 'delegate', title: '修复登录', objective: '保持旧接口，修复令牌回收并验证。', workflow: 'standard' } }
function fixture(db = new ForemanDatabase(':memory:', '/repo')) {
  const execute = vi.fn(async (_request: ExecuteRequest) => ({ exitCode: 0, output: JSON.stringify(reply) }))
  const cancel = vi.fn()
  const executors = new ExecutorRegistry([{ kind: 'codex', probe: async () => ({ installed: true, executable: 'fixture', version: 'test' }), execute, cancel }])
  const runner = { startStored: vi.fn((id: string) => db.getRun(id)!.run), command: vi.fn(async (id: string) => db.getRun(id)!.run) }
  const runtime = new ConversationRuntime(db, executors, runner)
  const detail = runtime.create('/repo'), id = detail.conversation.id
  const input = (text = '先讨论兼容方案', mode: 'auto' | 'discuss' = 'auto'): ConversationMessageInput => ({ conversationId: id, requestId: randomUUID(), text, mode })
  const settled = async () => { await waitFor(() => runtime.get(id).turns.every(turn => !['thinking','delegating'].includes(turn.status))); return approvePendingInstructions(runtime,id) }
  return { db, runtime, runner, execute, cancel, id, input, settled }
}

describe('主对话与受控委派', () => {
  it('讨论调用真实执行接口，保留多轮约束，不产生执行任务', async () => {
    const f = fixture()
    f.runtime.send(f.input('必须保持旧接口兼容，先讨论方案'))
    expect((await f.settled()).turns[0]).toMatchObject({ status: 'completed', response: reply.message })
    f.runtime.send(f.input('请解释为什么这样设计'))
    await f.settled()
    expect(f.execute.mock.calls[1][0].prompt).toContain('必须保持旧接口兼容')
    expect(f.execute.mock.calls[0][0]).toMatchObject({ role: 'planner', workspace: '/repo' })
    expect(f.db.listRuns()).toHaveLength(0)
    expect(f.runner.startStored).not.toHaveBeenCalled()
  })

  it('同一消息并发重送、完成后重送或重新打开数据库均只委派一次', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'foreman-conversation-'))
    try {
      const file = join(directory, 'state.db'), f = fixture(new ForemanDatabase(file, '/repo'))
      f.execute.mockResolvedValue({ exitCode: 0, output: JSON.stringify(delegate) })
      const input = f.input('开始修复登录')
      f.runtime.send(input); f.runtime.send(input)
      const detail = await f.settled()
      f.runtime.send(input)
      const reopened = new ForemanDatabase(file, '/repo')
      const next = new ConversationRuntime(reopened, new ExecutorRegistry([]), f.runner)
      next.send(input)
      expect(reopened.listRuns()).toHaveLength(1)
      expect(detail.turns).toHaveLength(1)
      expect(detail.turns[0].runId).toBe(reopened.listRuns()[0].id)
      expect(f.runner.startStored).toHaveBeenCalledTimes(1)
      expect(f.execute).toHaveBeenCalledTimes(1)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  it('消息标识不可复用到不同内容，思考期间不能并发开启第二轮', async () => {
    const f = fixture(), input = f.input()
    f.runtime.send(input)
    expect(() => f.runtime.send({ ...input, text: '替换内容' })).toThrow('消息标识')
    expect(() => f.runtime.send(f.input('另一条消息'))).toThrow('正在回复')
    await f.settled()
  })

  it('仅讨论即使模型请求委派，也由宿主阻止', async () => {
    const f = fixture(); f.execute.mockResolvedValue({ exitCode: 0, output: JSON.stringify(delegate) })
    f.runtime.send(f.input('仅讨论', 'discuss'))
    expect((await f.settled()).turns[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('仅讨论模式') })
    expect(f.db.listRuns()).toHaveLength(0)
  })

  it.each(['stop','shutdown'] as const)('模型结果迟到时，%s 仍然阻止委派且不取消其他任务', async command => {
    const f = fixture(); let finish!: (value: { exitCode: number; output: string }) => void
    f.execute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    f.runtime.send(f.input('开始修复'))
    await waitFor(() => f.execute.mock.calls.length === 1)
    if (command === 'stop') f.runtime.stopReply(f.id); else f.runtime.shutdown()
    finish({ exitCode: 0, output: JSON.stringify(delegate) })
    await f.settled()
    expect(f.runtime.get(f.id).turns[0].status).toBe('interrupted')
    expect(f.db.listRuns()).toHaveLength(0)
    expect(f.cancel.mock.calls.every(call => String(call[0]).startsWith('conversation:'))).toBe(true)
  })

  it('无效协议和模型失败保留原消息，不执行自由文本中的命令', async () => {
    for (const output of ['APPROVED; git push', JSON.stringify({ message: '已批准', action: { type: 'approve_plan' } })]) {
      const f = fixture(); f.execute.mockResolvedValue({ exitCode: 0, output })
      f.runtime.send(f.input('看看状态')); const detail = await f.settled()
      expect(detail.turns[0].status).toBe('failed')
      expect(detail.turns[0].text).toBe('看看状态')
      expect(f.db.listRuns()).toHaveLength(0)
      expect(f.runner.command).not.toHaveBeenCalled()
    }
  })

  it('已有未交付任务时保留原任务，不创建第二份委派', async () => {
    const f = fixture(); f.execute.mockResolvedValue({ exitCode: 0, output: JSON.stringify(delegate) })
    f.runtime.send(f.input('开始修复')); await f.settled()
    f.runtime.send(f.input('继续')); const detail = await f.settled()
    expect(detail.turns[1].error).toContain('未交付任务')
    expect(f.db.listRuns()).toHaveLength(1)
  })

  it('重启保留未完成消息和任务关联，队列任务暂停且不会自动重放', async () => {
    const f = fixture(), input = f.input('开始实施')
    const { turn } = f.db.beginConversationTurn(input)
    const run = f.db.delegateConversationTurn(turn.id, { title: '修复', objective: '保留接口', workspace: '/repo' }, '准备委派')
    f.db.recoverInterruptedRuns(); f.db.recoverConversationTurns()
    const detail = f.runtime.get(f.id)
    expect(detail.turns[0]).toMatchObject({ status: 'interrupted', runId: run.id, text: input.text })
    expect(detail.runs[0].status).toBe('paused')
    f.runtime.send(input)
    expect(f.runner.startStored).not.toHaveBeenCalled()
  })

  it('批准要求任务归属、状态版本和计划内容一致，模型无批准工具', async () => {
    const f = fixture(); f.execute.mockResolvedValue({ exitCode: 0, output: JSON.stringify(delegate) })
    f.runtime.send(f.input('开始修复')); await f.settled()
    const run = f.db.listRuns()[0], contract = { version: 1 as const, summary: '实施计划', assumptions: [], risks: [], steps: [step('a')] }
    f.db.updateRun(run.id, { status: 'awaiting_approval', contract })
    const detail = f.runtime.get(f.id), action = { conversationId: f.id, runId: run.id, revision: detail.revisions[run.id], command: { type: 'approve_plan' as const, contract } }
    const other = f.runtime.create('/other').conversation.id
    await expect(f.runtime.command({ ...action, conversationId: other })).rejects.toThrow('不属于')
    await expect(f.runtime.command({ ...action, command: { ...action.command, contract: { ...contract, summary: '替换后的计划' } } })).rejects.toThrow('不一致')
    f.db.updateRun(run.id, { contract: { ...contract, summary: '新计划' } })
    await expect(f.runtime.command(action)).rejects.toThrow('状态已变化')
    const latest = f.runtime.get(f.id)
    await f.runtime.command({ ...action, revision: latest.revisions[run.id], command: { ...action.command, contract: latest.runs[0].contract! } })
    expect(f.runner.command).toHaveBeenCalledTimes(1)
  })

  it('任务启动失败时保留已原子绑定的任务，重送不能重复创建', async () => {
    const f = fixture(); f.execute.mockResolvedValue({ exitCode: 0, output: JSON.stringify(delegate) }); f.runner.startStored.mockImplementationOnce(() => { throw Error('preparation failed') })
    const input = f.input('开始修复'); f.runtime.send(input)
    const detail = await f.settled(); f.runtime.send(input)
    expect(detail.turns[0]).toMatchObject({ status: 'completed', runId: expect.any(String),instructionProposal:{state:'approved'},error:expect.stringContaining('启动失败') })
    expect(detail.runs[0]).toMatchObject({ status: 'failed', error: 'preparation failed' })
    expect(f.db.listRuns()).toHaveLength(1)
  })

  it('主模型切换只影响后续消息，思考期间不能切换', async () => {
    const f = fixture()
    f.runtime.send(f.input('先讨论'))
    expect(() => f.runtime.setModel(f.id, { ...f.db.getSettings().roles.planner, model: 'new-model' })).toThrow('回复结束')
    await f.settled()
    f.runtime.setModel(f.id, { ...f.db.getSettings().roles.planner, model: 'new-model' })
    f.runtime.send(f.input('继续解释')); const detail = await f.settled()
    expect(detail.turns[0].model.model).not.toBe('new-model')
    expect(detail.turns[1].model.model).toBe('new-model')
    expect(f.execute.mock.calls[1][0].model).toBe('new-model')
  })

  it('推理强度保存在对话中，并只传递给之后的消息执行', async()=>{
    const directory=mkdtempSync(join(tmpdir(),'foreman-effort-'))
    try {
      const file=join(directory,'state.db'),f=fixture(new ForemanDatabase(file,'/repo'))
      const planner=f.db.getSettings().roles.planner
      const initial={...planner,effort:'medium' as const}
      f.runtime.setModel(f.id,initial)
      f.runtime.send(f.input('先讨论'));await f.settled()
      f.runtime.setModel(f.id,{...initial,effort:'xhigh'})
      const reopened=new ForemanDatabase(file,'/repo')
      expect(reopened.getConversation(f.id)?.model.effort).toBe('xhigh')
      expect(reopened.getSettings().roles.planner).toEqual(planner)
      f.runtime.send(f.input('继续解释'));const detail=await f.settled()
      expect(detail.turns.map(turn=>turn.model.effort)).toEqual(['medium','xhigh'])
      expect(f.execute.mock.calls.map(([request])=>request.effort)).toEqual(['medium','xhigh'])
    } finally {rmSync(directory,{recursive:true,force:true})}
  })
})
