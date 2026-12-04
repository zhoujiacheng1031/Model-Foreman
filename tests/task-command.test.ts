import { describe, expect, it } from 'vitest'
import { defaultSettings } from '../src/main/storage/database'
import type { AgentTask, RunEvent, RunSummary } from '../src/shared/contracts'
import { taskCommandGroups } from '../src/renderer/src/task-command-sidebar'
import { agentActivity, agentDisplayStatus, agentElapsed, formatAgentElapsed } from '../src/renderer/src/agent-activity'

const task: AgentTask = { id: 'a', stepId: 'ui', title: '登录界面', config: defaultSettings('/repo').roles.implementer, status: 'running', dependencies: [], files: ['login.ts'], attempt: 2, updatedAt: '2026-11-25T06:00:00Z' }
const run = (patch: Partial<RunSummary> = {}): RunSummary => ({ id: 'r', title: '登录', objective: '校验邮箱', workspace: '/repo', status: 'implementing', createdAt: '', updatedAt: '2026-11-25T06:00:00Z', agentTasks: [task], contract: { version: 1, summary: '登录', assumptions: [], risks: [], steps: [{ id: 'ui', title: '界面', description: '补充校验', files: ['login.ts'], status: 'approved', acceptanceCriteria: ['显示邮箱错误'], verificationCommands: ['npm test'] }] }, ...patch })
const event = (patch: Partial<RunEvent>): RunEvent => ({ runId: 'r', phase: 'implementing', kind: 'result', at: '2026-11-25T06:00:01Z', message: '[agent:ui:a] 已编辑 login.ts', ...patch })

describe('task command desk data', () => {
  it('keeps running, approval, pause, delivery and resolved work in distinct project-scoped groups', () => {
    const runs = [run(), run({ id: 'approval', status: 'awaiting_approval' }), run({ id: 'pause', status: 'paused' }), run({ id: 'delivery', status: 'completed' }), run({ id: 'merged', status: 'completed', resolution: 'merged' }), run({ id: 'failed', status: 'failed' }), run({ id: 'other-project', workspace: '/other' })]
    const groups = taskCommandGroups(runs, '/repo', '')
    expect(groups.map(group => group.tasks.map(run => run.id))).toEqual([['r'], ['approval', 'pause', 'delivery'], ['merged', 'failed']])
    expect(taskCommandGroups(runs, '/repo', '登录 校验').flatMap(group => group.tasks)).toHaveLength(6)
    expect(taskCommandGroups(runs, '/repo', '不存在').flatMap(group => group.tasks)).toEqual([])
  })

  it('only completes explicitly scoped results and keeps status messages and unverified criteria distinct', () => {
    const items = agentActivity(task, run(), [event({ message: '[agent:ui:other] 不能归给本成员' }), event({ runId: 'other' }), event({ kind: 'stdout', message: '[agent:ui:a] 模型输出' }), event({ kind: 'status', message: '[agent:ui:a] 正在读取文件' }), event({})])
    expect(items).toEqual([{ text: '正在读取文件', state: 'active' }, { text: '已编辑 login.ts', state: 'recorded' }, { text: '待验收：显示邮箱错误', state: 'pending' }, { text: '待验证：npm test', state: 'pending' }])
  })

  it('shows failures from the actual check and never marks acceptance criteria complete from an implementation report', () => {
    const report = { summary: '已实现', filesChanged: ['login.ts'], commandsRun: ['npm test'], unresolved: [] }
    const verification = { origin: 'foreman-local-verifier' as const, status: 'failed' as const, passed: false, checks: [{ command: 'npm test', exitCode: 1, passed: false, durationMs: 1, output: 'failed' }], commit: '', workspaceFingerprint: '', startedAt: '', completedAt: '' }
    const items = agentActivity({ ...task, report }, run({ verification }), [])
    expect(items[0]).toMatchObject({ state: 'recorded' })
    expect(items[1]).toMatchObject({ text: '待验收：显示邮箱错误', state: 'pending' })
    expect(items[2]).toMatchObject({ state: 'failed', text: '验证：npm test' })
  })

  it('keeps JSON result output concise without exposing it as a fabricated action list', () => {
    expect(agentActivity(task, run(), [event({ message: '[agent:ui:a] {"summary":"已完成输入校验"}' })])[0].text).toBe('已完成输入校验')
    expect(agentActivity(task, run(), [event({ message: '[agent:ui:a] {"output":[1,2,3]}' })])[0].text).toBe('执行结果已记录，展开查看完整报告。')
  })

  it('uses the current attempt metric and stops deriving a running timer after a pause', () => {
    const now = Date.parse('2026-11-25T06:01:00Z')
    expect(agentElapsed(task, run(), now)).toBe(60000)
    expect(agentElapsed(task, run({ status: 'paused' }), now)).toBeUndefined()
    expect(agentElapsed({ ...task, updatedAt: 'invalid' }, run(), now)).toBeUndefined()
    const metric = { id: 'm', agentTaskId: 'a', stage: 'implementer' as const, label: '', attempt: 2, status: 'completed' as const, executor: 'codex', startedAt: '', completedAt: '', durationMs: 1234, inputTokens: 0, outputTokens: 0, costUsd: 0, resourceDetail: '' }
    expect(agentElapsed(task, run({ stageMetrics: [metric] }), now)).toBe(1234)
  })

  it('keeps long task durations compact without displaying invalid timestamps', () => {
    expect(formatAgentElapsed(756000)).toBe('12分 36秒')
    expect(formatAgentElapsed(7399000)).toBe('2时 3分')
    expect(formatAgentElapsed()).toBe('')
    expect(formatAgentElapsed(Number.NaN)).toBe('')
  })

  it('never presents a stale running member as executing through an approval or pause gate', () => {
    expect(agentDisplayStatus(task, run({ status: 'awaiting_approval' }))).toBe('pending')
    expect(agentDisplayStatus(task, run({ status: 'paused' }))).toBe('interrupted')
    expect(agentDisplayStatus(task, run())).toBe('running')
    expect(agentDisplayStatus({ ...task, status: 'integrated' }, run({ status: 'completed' }))).toBe('integrated')
  })

  it('excludes earlier-attempt records when a new execution start is known', () => {
    const records = agentActivity(task, run(), [event({ at: '2026-11-25T05:59:00Z', message: '[agent:ui:a] 旧尝试的修改' }), event({})])
    expect(records.some(item => item.text === '旧尝试的修改')).toBe(false)
    expect(records[0].text).toBe('已编辑 login.ts')
  })
})
