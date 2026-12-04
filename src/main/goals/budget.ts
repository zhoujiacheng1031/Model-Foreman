import type { GoalSummary } from '../../shared/contracts'

export function goalBudgetExceeded(goal: GoalSummary): string | undefined {
  if (goal.timeBudgetSeconds && Date.now() - Date.parse(goal.createdAt) >= goal.timeBudgetSeconds * 1000) return '时间预算已耗尽'
  if (goal.tokenBudget && goal.tokensUsed >= goal.tokenBudget) return 'Token 预算已耗尽'
  if (goal.costBudgetUsd && goal.costUsedUsd >= goal.costBudgetUsd) return '费用预算已耗尽'
  if (goal.iteration >= goal.maxIterations) return '最大 Goal 循环次数已耗尽'
  return undefined
}
