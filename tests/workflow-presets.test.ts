import { describe, expect, it } from 'vitest'
import { defaultSettings, ForemanDatabase } from '../src/main/storage/database'
import { appSettingsSchema } from '../src/main/validation'
import { applyWorkflowPreset, customModelInUse, deleteWorkflowPreset, saveWorkflowPreset, workflowPresetState } from '../src/shared/workflow-presets'

describe('协作组合', () => {
  it('跨客户端、模型与并行分工可保存、持久化和恢复，保留审批与验证设置', () => {
    const original = defaultSettings('/repo')
    original.roles.planner = { ...original.roles.planner, executor: 'antigravity', model: 'my-planning-model', effort: 'default' }
    original.roles.reviewer = { ...original.roles.reviewer, executor: 'gemini', model: 'my-audit-model', effort: 'default' }
    original.execution = { maxParallelAgents: 3, agents: [{ ...original.roles.implementer, executor: 'claude', model: 'alternate-builder', skills: ['test-skill'] }] }
    const saved = saveWorkflowPreset(original, 'combo-a', '项目开发')
    original.execution.agents[0].skills.push('later')
    expect(saved.workflowPresets![0].execution.agents[0].skills).toEqual(['test-skill'])
    const second = saveWorkflowPreset({ ...saved, roles: { ...saved.roles, planner: { ...saved.roles.planner, executor: 'opencode', model: 'other-provider/planner' } }, execution: { maxParallelAgents: 1, agents: [] } }, 'combo-b', '方案推演')
    const database = new ForemanDatabase(':memory:', '/repo')
    database.saveSettings(appSettingsSchema.parse(second))
    const restored = applyWorkflowPreset(database.getSettings(), 'combo-a')
    expect(restored.roles).toEqual(saved.roles)
    expect(restored.execution).toEqual(saved.workflowPresets![0].execution)
    expect(restored.verification).toEqual(second.verification)
    expect(restored.approvals).toEqual(second.approvals)
    expect(workflowPresetState(restored).modified).toBe(false)
    restored.roles.planner.model = 'later-model'
    expect(workflowPresetState(restored).modified).toBe(true)
    expect(restored.workflowPresets![0].roles.planner.model).toBe('my-planning-model')
  })

  it('删除保存组合保留当前角色；API 连接在保存组合中被引用时仍算使用中', () => {
    const original = defaultSettings('/repo')
    original.roles.reviewer = { ...original.roles.reviewer, executor: 'custom', model: 'api-connection-a' }
    const saved = saveWorkflowPreset(original, 'combo-a', '独立审核')
    const changed = { ...saved, roles: defaultSettings('/repo').roles }
    expect(customModelInUse(changed, 'api-connection-a')).toBe(true)
    const deleted = deleteWorkflowPreset(changed, 'combo-a')
    expect(deleted.roles).toEqual(changed.roles)
    expect(deleted.activeWorkflowPresetId).toBeUndefined()
    expect(customModelInUse(deleted, 'api-connection-a')).toBe(false)
    expect(() => applyWorkflowPreset(deleted, 'combo-a')).toThrow('不可用')
  })

  it('旧配置兼容，并拒绝重名、空名、超限与重复标识', () => {
    const original = defaultSettings('/repo')
    expect(appSettingsSchema.safeParse(original).success).toBe(true)
    const saved = saveWorkflowPreset(original, 'combo-a', '组合一')
    expect(() => saveWorkflowPreset(saved, 'combo-b', '组合一')).toThrow('同名')
    expect(() => saveWorkflowPreset(saved, 'combo-b', '   ')).toThrow('名称')
    expect(appSettingsSchema.safeParse({ ...saved, workflowPresets: [...saved.workflowPresets!, saved.workflowPresets![0]] }).success).toBe(false)
    expect(appSettingsSchema.safeParse({ ...saved, workflowPresets: Array.from({ length: 33 }, (_, i) => ({ ...saved.workflowPresets![0], id: String(i), name: String(i) })) }).success).toBe(false)
  })
})
