import { useState } from 'react'
import { ArrowUp, Check, Circle, ClipboardList, FlaskConical, LoaderCircle, Paperclip, Minus, Target, X } from 'lucide-react'
import type { AppSettings, RunEvent, RunSummary } from '../../shared/contracts'
import { executorLabel, modelLabel } from '../../shared/executors'
import { AgentTaskPanel } from './parallel-agents'
import { taskProgress } from './task-progress'

function usesParallelAgents(run: RunSummary) {
  return Boolean(run.agentTasks?.length && run.executionPolicy?.maxParallelAgents !== 1 && !(run.reviewAttempt && run.reviewAttempt > 0))
}

/** Historical execution evidence takes precedence over today's role configuration. */
export function runRoleProgress(run: RunSummary, settings: AppSettings) {
  const phases = taskProgress(run)
  return ([['planner', '规划者', 0], ['implementer', '执行者', 1], ['verifier', '独立验证', 2], ['reviewer', '审核者', 3]] as const).map(([role, label, index]) => {
    const phase = phases[index]
    const metric = [...(run.stageMetrics ?? [])].reverse().find((item) => item.stage === role && (!item.agentTaskId || usesParallelAgents(run)))
    const agents = role === 'implementer' && usesParallelAgents(run) ? run.agentTasks ?? [] : []
    const config = role === 'verifier' ? undefined : settings.roles[role]
    const source = role === 'verifier' ? 'Foreman · 本地命令'
      : agents.length ? agents.map((agent, index) => `${executorLabel(agent.config.executor).replace(' CLI', '')} ${String.fromCharCode(65 + index)}`).join(' / ')
      : metric ? modelLabel(metric.model ?? metric.executor)
      : config ? `${executorLabel(config.executor).replace(' CLI', '')} · 当前配置` : '尚无记录'
    let status = phase.state === 'done' ? '已完成' : phase.state === 'failed' ? '失败' : phase.state === 'stopped' ? '已暂停' : phase.state === 'skipped' ? '已跳过' : phase.state === 'active' ? '进行中' : '待执行'
    if (phase.state === 'active' && run.status === 'implementing' && role === 'implementer') status = '正在实现'
    if (phase.state === 'active' && ['awaiting_approval', 'awaiting_review_approval'].includes(run.status)) status = '等待批准'
    return { role, label, source, state: phase.state, status }
  })
}

function StateMark({ state }: { state: string }) {
  return state === 'done' ? <Check size={15} /> : state === 'active' ? <LoaderCircle size={16} className="spin" /> : state === 'failed' ? <X size={15} /> : ['skipped', 'stopped'].includes(state) ? <Minus size={15} /> : <Circle size={16} />
}

export function RunFocus({ run, settings, events }: { run: RunSummary; settings: AppSettings; events: RunEvent[] }) {
  return <div className="run-focus-content execution-scroll">
    <h2 className="execution-heading">执行</h2>
    <div className="run-contract-brief"><ClipboardList size={20} /><p><span>任务要求：</span>{run.contract?.summary ?? run.objective}</p></div>
    {usesParallelAgents(run) ? <AgentTaskPanel run={run} events={events} /> : <section className="run-solo-progress"><h3>{run.status === 'planning' ? '正在规划任务' : '执行进度'}</h3><p>{run.implementationReport?.summary ?? (run.status === 'planning' ? '正在理解目标并制定执行计划。' : run.status === 'awaiting_approval' ? '请先检查计划，批准后开始实现。' : run.status === 'implementing' ? '主执行者正在按合同和最新补充要求工作，具体过程可在日志中查看。' : run.status === 'queued' ? '正在准备任务环境。' : '计划、变更与执行记录保留在当前任务中。')}</p><dl className="execution-role-list">{runRoleProgress(run, settings).map(item => <div key={item.role} className={item.state}><StateMark state={item.state} /><dt>{item.label}<small>{item.source}</small></dt><dd>{item.status}</dd></div>)}</dl></section>}
  </div>
}

export function RunVerificationStatus({ run, onInspect }: { run: RunSummary; onInspect: () => void }) {
  const message = run.verification?.status === 'passed' ? '独立验证已通过' : run.verification?.status === 'failed' ? '独立验证未通过' : run.verification?.status === 'skipped' ? '独立验证已跳过' : run.status === 'verifying' ? '正在运行独立验证' : run.status === 'paused' ? '任务已暂停，等待恢复' : run.status === 'implementing' || run.status === 'planning' || run.status === 'queued' ? '等待实现完成后运行测试' : '尚无独立验证结果'
  return <button type="button" className={`run-verification-hint ${run.verification?.status ?? ''}`} aria-label="查看独立验证结果" onClick={onInspect}><FlaskConical size={22} /><span>{message}</span></button>
}

export function RunSupplementComposer({ run, paused, busy, onPrepare }: { run: RunSummary; paused: boolean; busy: boolean; onPrepare: (instructions: string) => Promise<boolean> }) {
  const [value, setValue] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submit = async () => {
    if (!value.trim() || busy || submitting) return
    setSubmitting(true)
    try { await onPrepare(value.trim()) } finally { setSubmitting(false) }
  }
  const executors = [...new Set((run.agentTasks ?? []).map(task => executorLabel(task.config.executor).replace(' CLI', '')))].join(' / ')
  const waitingPlan = run.status === 'awaiting_approval'
  const waitingReview = run.status === 'awaiting_review_approval'
  const action = paused ? '补充内容并恢复' : waitingPlan ? '修改计划要求' : waitingReview ? '补充要求并返工' : '暂停并补充要求'
  return <form className="run-supplement-composer" onSubmit={(event) => { event.preventDefault(); void submit() }}>
    <Paperclip className="supplement-context-icon" size={22} aria-hidden="true" />
    <textarea aria-label="补充任务要求" placeholder={waitingPlan ? '补充目标或约束，重新生成计划…' : waitingReview ? '补充修改要求，重新实现与验收…' : '向任务补充要求…'} value={value} disabled={busy || submitting} rows={1} onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); void submit() } }} />
    <span className="supplement-executor" title="当前任务的执行者">{executors || '执行者'}</span>
    <span className="supplement-hint">{paused ? '确认后恢复' : waitingPlan ? '补充后重新规划' : waitingReview ? '补充后重新验收' : '先暂停，再补充'}</span>
    <button type="submit" title={action} aria-label={action} disabled={!value.trim() || busy || submitting}>{submitting ? <LoaderCircle size={18} className="spin" /> : <ArrowUp size={19} />}</button>
  </form>
}
