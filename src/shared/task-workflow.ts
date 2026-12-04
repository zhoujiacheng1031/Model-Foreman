import type { RoleKey, TaskWorkflow } from './contracts'

export const taskWorkflows: Array<{ id: TaskWorkflow; label: string; description: string; stages: string }> = [
  { id: 'quick', label: '轻量', description: '适合目标明确的小改动，直接实现后验证与审核。', stages: '实现 → 验证 → 审核' },
  { id: 'standard', label: '标准', description: '先规划再执行，按当前审批设置推进。', stages: '规划 → 实现 → 验证 → 审核' },
  { id: 'strict', label: '严格', description: '人工批准计划和审核，独立验证通过后交付。', stages: '批准计划 → 实现 → 验证 → 人工审核' }
]

export function workflowRoles(workflow: TaskWorkflow = 'standard'): RoleKey[] {
  return workflow === 'quick' ? ['implementer', 'reviewer'] : ['planner', 'implementer', 'reviewer']
}
