import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { ForemanDatabase } from '../src/main/storage/database'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ExecutorRegistry } from '../src/main/executors/registry'
import type { ExecuteRequest, ExecuteResult } from '../src/main/executors/types'
import type { ConversationBatchTask } from '../src/shared/conversations'
import { ConversationContext } from '../src/main/conversations/context'
import { waitFor } from './helpers/recovery'
import { Orchestrator } from '../src/main/orchestrator'
import { approvePendingInstructions } from './helpers/conversation-instructions'

const task = (name: string): ConversationBatchTask => ({ title: name, objective: `独立实现 ${name}`, workflow: 'standard', files: [`src/${name}`] })
function fixture() {
  const db = new ForemanDatabase(':memory:', '/repo')
  const execute = vi.fn(async (_request: ExecuteRequest): Promise<ExecuteResult> => ({ exitCode: 0, output: JSON.stringify({ message: '已收到', action: { type: 'reply' } }), usage: { inputTokens: 5, outputTokens: 3, costUsd: .01 } }))
  const registry = new ExecutorRegistry([{ kind: 'codex', execute, cancel() {}, probe: async () => ({ installed: true, executable: 'fixture', version: 'test' }) }])
  const runner = { startStored: vi.fn((id: string) => { db.updateRun(id, { status: 'planning' }); return db.getRunSummary(id)! }), command: vi.fn(async (id: string) => db.getRunSummary(id)!) }
  const runtime = new ConversationRuntime(db, registry, runner)
  const id = runtime.create('/repo').conversation.id
  const input = (text = '开始独立实现') => ({ conversationId: id, requestId: randomUUID(), text, mode: 'auto' as const })
  const settled = async () => { await waitFor(() => runtime.get(id).turns.every(turn => !['thinking','delegating'].includes(turn.status))); return approvePendingInstructions(runtime,id) }
  const batch = (tasks: ConversationBatchTask[]) => execute.mockResolvedValue({ exitCode: 0, output: JSON.stringify({ message: '委派独立工作', action: { type: 'delegate_batch', tasks } }), usage: { inputTokens: 5, outputTokens: 3, costUsd: .01 } })
  return { db, runtime, registry, runner, execute, id, input, settled, batch }
}

describe('对话并行委派与预算', () => {
  it('原任务工作台不能越过对话队列、并发和预算，拒绝后保持检查点', async () => {
    const f = fixture(); f.batch([task('a'),task('b'),task('c')]); f.runtime.send(f.input()); const detail = await f.settled()
    const [a,b,c] = detail.runs
    const orchestrator = new Orchestrator(f.db,f.registry,{} as never,()=>{})
    expect(() => orchestrator.startStored(c.id)).toThrow('委派队列')
    f.db.updateRun(b.id,{status:'paused',checkpointPhase:'implementing'})
    f.runtime.setPolicy(f.id,{...detail.conversation.policy!,maxConcurrentRuns:1},detail.conversation.policyVersion!)
    expect(() => orchestrator.resume(b.id)).toThrow('并发任务')
    expect(f.db.getRunSummary(b.id)?.status).toBe('paused')
    f.db.updateRun(a.id,{status:'completed'})
    const current = f.runtime.get(f.id)
    f.runtime.setPolicy(f.id,{...current.conversation.policy!,maxModelCalls:1},current.conversation.policyVersion!)
    expect(() => orchestrator.resume(b.id)).toThrow('调用次数')
    expect(f.db.getRunSummary(b.id)?.status).toBe('paused')
    f.db.updateRun(b.id,{checkpointPhase:'awaiting_approval'})
    expect(orchestrator.resume(b.id).status).toBe('awaiting_approval')
    expect(f.execute).toHaveBeenCalledTimes(1)
  })
  it('整批原子保存并去重，最多同时启动两个任务，释放名额后再启动第三个', async () => {
    const f = fixture(); f.batch([task('a'),task('b'),task('c')]); const input = f.input()
    f.runtime.send(input); const detail = await f.settled(); f.runtime.send(input)
    expect(detail.runs).toHaveLength(3)
    expect(detail.turns[0].runIds).toHaveLength(3)
    expect(f.runner.startStored).toHaveBeenCalledTimes(2)
    expect(detail.jobs?.map(job => job.state)).toEqual(['running','running','waiting'])
    f.execute.mockResolvedValue({exitCode:0,output:JSON.stringify({message:'第三个任务排队中',action:{type:'reply'}})})
    f.runtime.send(f.input('汇报当前任务范围和排队状态')); await f.settled()
    const prompt = f.execute.mock.calls.at(-1)![0].prompt
    expect(prompt).toContain('"fileScope":["src/a"]')
    expect(prompt).toContain('"queue":{"state":"waiting"')
    f.db.updateRun(detail.runs[0].id, { status: 'completed' }); f.runtime.tick()
    expect(f.runner.startStored).toHaveBeenCalledTimes(3)
    expect(f.runtime.get(f.id).jobs?.filter(job => job.state === 'waiting')).toHaveLength(0)
  })
  it.each([['src/auth','src/auth/token.ts'],['src/Auth','src/auth'],['src/auth','../escape']])('重叠或越界范围 %s / %s 不留下半批任务', async (left,right) => {
    const f = fixture(); f.batch([{ ...task('a'),files:[left] },{ ...task('b'),files:[right] }]); f.runtime.send(f.input()); const detail = await f.settled()
    expect(detail.turns[0].status).toBe('failed')
    expect(detail.runs).toHaveLength(0)
    expect(detail.jobs).toHaveLength(0)
  })
  it('不同批次的未交付范围仍然保留，不得靠新批次重复占用', async () => {
    const f = fixture(); f.batch([task('a')]); f.runtime.send(f.input()); await f.settled()
    f.batch([task('a'),task('c')]); f.runtime.send(f.input('再增加两个任务')); const detail = await f.settled()
    expect(detail.runs).toHaveLength(1)
    expect(detail.turns[1].error).toContain('范围重叠')
  })
  it('重启保留未启动队列，已派发任务暂停，不重复派发原任务', async () => {
    const f = fixture(); f.batch([task('a'),task('b'),task('c')]); f.runtime.send(f.input()); const detail = await f.settled()
    f.db.recoverInterruptedRuns(); f.db.recoverConversationTurns(); f.db.recoverConversationCalls()
    const started: string[] = []
    const next = new ConversationRuntime(f.db, f.registry, { ...f.runner, startStored: id => { started.push(id); f.db.updateRun(id,{ status:'planning' }); return f.db.getRunSummary(id)! } })
    next.tick()
    expect(started).toEqual([detail.runs[2].id])
    expect(next.get(f.id).jobs?.slice(0,2).map(job => job.state)).toEqual(['paused','paused'])
    expect(next.get(f.id).runs.slice(0,2).map(run => run.status)).toEqual(['paused','paused'])
  })
  it('执行者配置在入队时冻结，后续设置变化不替换已委派的模型', async () => {
    const f = fixture(), settings = f.db.getSettings()
    settings.execution = { maxParallelAgents: 4, agents: [{ ...settings.roles.implementer, model: 'worker-B' }] }; f.db.saveSettings(settings)
    f.batch([{ ...task('a'),workerId:'agent-1' }]); f.runtime.send(f.input()); const detail = await f.settled()
    settings.execution.agents[0].model = 'worker-C'; f.db.saveSettings(settings)
    expect(f.runtime.get(f.id).runs[0].executionModels?.implementer.model).toBe('worker-B')
    expect(detail.runs[0].executionPolicy?.maxParallelAgents).toBe(1)
  })
  it('并发模型调用按事务预留次数，不会同时越过调用上限', async () => {
    const f = fixture(), detail = f.runtime.get(f.id)
    f.runtime.setPolicy(f.id,{ ...detail.conversation.policy!,maxModelCalls:1 },detail.conversation.policyVersion!)
    const turn = f.db.beginConversationTurn(f.input()).turn
    const request: ExecuteRequest = { runId:`conversation:${turn.id}`,role:'planner',model:'fixture',effort:'low',workspace:'/repo',prompt:'test',emit() {} }
    const outcomes = await Promise.allSettled([f.registry.get('codex').execute(request), f.registry.get('codex').execute(request)])
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual(['fulfilled','rejected'])
    expect(f.execute).toHaveBeenCalledTimes(1)
    expect(f.db.conversationUsage(f.id)).toMatchObject({ modelCalls:1,tokens:8,costUsd:.01 })
  })
  it('达到 Token 或费用上限后不再调用模型，调整预算后可明确继续', async () => {
    for (const limits of [{ tokenBudget:8 },{ costBudgetUsd:.01 }]) {
      const f = fixture(), original = f.runtime.get(f.id)
      f.runtime.setPolicy(f.id,{ ...original.conversation.policy!,...limits },original.conversation.policyVersion!)
      f.runtime.send(f.input('先讨论')); await f.settled()
      f.runtime.send(f.input('继续讨论')); expect((await f.settled()).turns[1].status).toBe('failed')
      expect(f.execute).toHaveBeenCalledTimes(1)
      const current = f.runtime.get(f.id)
      f.runtime.setPolicy(f.id,{ ...current.conversation.policy!,tokenBudget:100,costBudgetUsd:1 },current.conversation.policyVersion!)
      f.runtime.send(f.input('调整预算后继续')); expect((await f.settled()).turns[2].status).toBe('completed')
      expect(f.execute).toHaveBeenCalledTimes(2)
    }
  })
  it('费用未报告不会算成零费用，配置费用上限时阻止后续调用', async () => {
    const f = fixture(), original = f.runtime.get(f.id)
    f.runtime.setPolicy(f.id,{ ...original.conversation.policy!,costBudgetUsd:1 },original.conversation.policyVersion!)
    f.execute.mockResolvedValue({ exitCode:0,output:JSON.stringify({ message:'回复',action:{type:'reply'} }),usage:{inputTokens:5,outputTokens:3} })
    f.runtime.send(f.input()); await f.settled(); f.runtime.send(f.input('再问一次')); const detail = await f.settled()
    expect(detail.usage?.unknownCostCalls).toBe(1)
    expect(detail.turns[1].error).toContain('未报告费用')
    expect(f.execute).toHaveBeenCalledTimes(1)
  })
  it('任务预算拒绝整批超额，过期设置不能覆盖新预算', async () => {
    const f = fixture(), original = f.runtime.get(f.id)
    f.runtime.setPolicy(f.id,{ ...original.conversation.policy!,maxTasks:1 },original.conversation.policyVersion!)
    expect(() => f.runtime.setPolicy(f.id,original.conversation.policy!,original.conversation.policyVersion!)).toThrow('已变化')
    f.batch([task('a'),task('b')]); f.runtime.send(f.input()); const detail = await f.settled()
    expect(detail.runs).toHaveLength(0)
    expect(detail.turns[0].error).toContain('任务总数上限')
  })
})

describe('可追溯上下文摘要', () => {
  it('长历史保留用户原文、引用来源与原始助手回复，并复用未变化的摘要', () => {
    const f = fixture()
    for (let i=0;i<12;i++) { const turn = f.db.beginConversationTurn(f.input(`用户约束 ${i}：必须保留旧接口`)).turn; f.db.updateConversationTurn(turn.id,{status:'completed',response:`方案 ${i}：${'具体说明'.repeat(1500)}最后细节`},['thinking']) }
    const context = new ConversationContext(f.db), built = context.build(f.id)
    expect(built.summary?.entries).toHaveLength(8)
    expect(built.summary?.entries[0].user).toBe('用户约束 0：必须保留旧接口')
    expect(built.summary!.summaryChars).toBeLessThan(built.summary!.originalChars)
    expect(context.build(f.id).summary?.id).toBe(built.summary?.id)
    expect(context.read(f.id,[built.summary!.entries[0].turnId])[0].assistant).toContain('最后细节')
    expect(() => context.read(f.id,[randomUUID()])).toThrow('不属于')
  })
  it('主助手可按引用读取历史原文，每次读取后的模型调用都计入同一预算', async () => {
    const f = fixture(), original = f.db.beginConversationTurn(f.input('方案 B 保留接口')).turn
    f.db.updateConversationTurn(original.id,{status:'completed',response:'完整方案 B：保留旧接口并新增兼容层'},['thinking'])
    f.execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'先读原文',action:{type:'read_context',turnIds:[original.id]}}),usage:{inputTokens:5,outputTokens:3,costUsd:.01}})
    f.runtime.send(f.input('解释之前的方案 B')); const detail = await f.settled()
    expect(f.execute).toHaveBeenCalledTimes(2)
    expect(f.execute.mock.calls[1][0].prompt).toContain('<retrieved_history>')
    expect(f.execute.mock.calls[1][0].prompt).toContain('完整方案 B')
    expect(detail.usage?.modelCalls).toBe(2)
    expect(detail.turns[1].usage?.inputTokens).toBe(10)
  })
})
