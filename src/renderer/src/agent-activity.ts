import type { AgentTask, RunEvent, RunSummary } from '../../shared/contracts'

export interface AgentActivity { text: string; state: 'recorded' | 'active' | 'pending' | 'failed' }

export function agentDisplayStatus(task: AgentTask, run: RunSummary): AgentTask['status'] {
  if (task.status !== 'running' || run.status === 'implementing') return task.status
  return ['queued', 'planning', 'awaiting_approval'].includes(run.status) ? 'pending' : 'interrupted'
}

/** Only scoped execution records and explicit reports may become completed actions. */
export function agentActivity(task: AgentTask, run: RunSummary, events: RunEvent[]): AgentActivity[] {
  const prefix = `[agent:${task.stepId}:${task.id}] `
  const metric = [...(run.stageMetrics ?? [])].reverse().find(metric => metric.agentTaskId === task.id && metric.attempt === task.attempt)
  const startedAt = Date.parse(metric?.startedAt ?? (task.status === 'running' || task.status === 'pending' ? task.updatedAt : ''))
  const records: AgentActivity[] = events.filter(event => event.runId === run.id && event.message.startsWith(prefix) && ['status', 'result', 'error'].includes(event.kind))
    .filter(event => !Number.isFinite(startedAt) || Date.parse(event.at) >= startedAt)
    .slice(-2).map(event => {
      let text = event.message.slice(prefix.length).replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
      if (text.trimStart().startsWith('{')) {
        try { const result = JSON.parse(text) as { summary?: string }; text = typeof result.summary === 'string' ? result.summary : '执行结果已记录，展开查看完整报告。' } catch { /* Preserve non-JSON output as text. */ }
      }
      return { text: text.length > 300 ? `${text.slice(0, 300)}…` : text, state: event.kind === 'error' ? 'failed' : event.kind === 'status' ? 'active' : 'recorded' }
    })
  if (!records.length && task.report?.filesChanged.length) records.push({ text: `已报告修改：${task.report.filesChanged.join('、')}`, state: 'recorded' })
  const step = run.contract?.steps.find(step => step.id === task.stepId)
  for (const criterion of (step?.acceptanceCriteria ?? []).slice(0, 2)) records.push({ text: `待验收：${criterion}`, state: 'pending' })
  for (const command of (step?.verificationCommands ?? []).slice(0, 1)) {
    const check = run.verification?.checks.find(check => check.command.trim() === command.trim())
    records.push({ text: `${check ? '验证' : '待验证'}：${command}`, state: check ? check.passed ? 'recorded' : 'failed' : 'pending' })
  }
  return records.slice(0, 5)
}

export function agentElapsed(task: AgentTask, run: RunSummary, now: number): number | undefined {
  const metric = [...(run.stageMetrics ?? [])].reverse().find(metric => metric.agentTaskId === task.id && metric.attempt === task.attempt)
  if (metric) return metric.durationMs
  const started = Date.parse(task.updatedAt)
  return task.status === 'running' && run.status === 'implementing' && Number.isFinite(started) && started <= now ? now - started : undefined
}

export function formatAgentElapsed(duration?: number): string {
  if (duration === undefined || !Number.isFinite(duration) || duration < 0) return ''
  const seconds = Math.floor(duration / 1000)
  const minutes = Math.floor(seconds / 60)
  return minutes >= 60 ? `${Math.floor(minutes / 60)}时 ${minutes % 60}分` : `${minutes}分 ${seconds % 60}秒`
}
