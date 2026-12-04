import type { GoalSummary, RunSummary } from './contracts'

export function branchSwitchWorkBlocker(workspace: string, runs: RunSummary[], goals: GoalSummary[]): string | undefined {
  if (runs.some(run => run.workspace === workspace && (run.resolution ?? 'open') === 'open' && run.status !== 'cancelled')) return '项目还有未交付任务，请先交付或清理任务后再切换分支。'
  if (goals.some(goal => goal.workspace === workspace && ['active', 'waiting_approval'].includes(goal.status))) return '项目目标仍在推进，请先暂停目标后再切换分支。'
}
