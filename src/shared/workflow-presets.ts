import type { AppSettings, RoleConfig, WorkflowPreset } from './contracts'

function role(config: RoleConfig): RoleConfig {
  return { executor: config.executor, model: config.model, effort: config.effort, prompt: config.prompt, skillMode: config.skillMode, skills: [...config.skills] }
}

export function workflowCombination(settings: Pick<AppSettings, 'roles' | 'execution'>): Pick<WorkflowPreset, 'roles' | 'execution'> {
  return {
    roles: { planner: role(settings.roles.planner), implementer: role(settings.roles.implementer), reviewer: role(settings.roles.reviewer) },
    execution: { maxParallelAgents: settings.execution?.maxParallelAgents ?? 1, agents: (settings.execution?.agents ?? []).map(role) }
  }
}

export function workflowPresetState(settings: AppSettings) {
  const preset = settings.workflowPresets?.find(item => item.id === settings.activeWorkflowPresetId)
  const modified = !!preset && JSON.stringify(workflowCombination(settings)) !== JSON.stringify(workflowCombination(preset))
  return { preset, modified, label: preset ? `${preset.name}${modified ? ' · 有修改' : ''}` : '自定义组合' }
}

export function applyWorkflowPreset(settings: AppSettings, id: string): AppSettings {
  const preset = settings.workflowPresets?.find(item => item.id === id)
  if (!preset) throw new Error('此协作组合已不可用，请重新选择')
  return { ...settings, ...workflowCombination(preset), activeWorkflowPresetId: preset.id }
}

export function saveWorkflowPreset(settings: AppSettings, id: string, name: string): AppSettings {
  const title = name.trim()
  if (!title || title.length > 80) throw new Error('组合名称需为 1–80 个字符')
  const presets = settings.workflowPresets ?? []
  if (presets.some(item => item.id !== id && item.name === title)) throw new Error('已有同名组合，请使用其他名称')
  if (!presets.some(item => item.id === id) && presets.length >= 32) throw new Error('最多保存 32 套协作组合')
  const preset: WorkflowPreset = { id, name: title, ...workflowCombination(settings) }
  return { ...settings, workflowPresets: [...presets.filter(item => item.id !== id), preset], activeWorkflowPresetId: id }
}

export function deleteWorkflowPreset(settings: AppSettings, id: string): AppSettings {
  return { ...settings, workflowPresets: (settings.workflowPresets ?? []).filter(item => item.id !== id), activeWorkflowPresetId: settings.activeWorkflowPresetId === id ? undefined : settings.activeWorkflowPresetId }
}

export function customModelInUse(settings: AppSettings, id: string): boolean {
  const combinations = [settings, ...(settings.workflowPresets ?? [])]
  return combinations.some(item => [...Object.values(item.roles), ...(item.execution?.agents ?? [])].some(config => config.executor === 'custom' && config.model === id))
}
