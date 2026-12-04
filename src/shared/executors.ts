import type { ExecutorKind, ModelDefinition } from './contracts'

export const additionalCliKinds = ['opencode', 'gemini', 'antigravity', 'cursor'] as const
export type AdditionalCliKind = typeof additionalCliKinds[number]
export const executorKinds: ExecutorKind[] = ['codex', 'claude', 'zcode', ...additionalCliKinds, 'custom']
export function usesNativeEffort(kind: ExecutorKind): boolean { return kind === 'zcode' || additionalCliKinds.some(item => item === kind) }
export const connectorDefaultModelId = 'connector-default'
export function connectorDefaultModel(kind: AdditionalCliKind): ModelDefinition {
  return { id: connectorDefaultModelId, label: `${executorLabel(kind)} 当前模型（原生配置）`, efforts: ['default'], source: 'builtin' }
}

export const zcodeDefaultModel: ModelDefinition = {
  id: 'native-default', label: 'ZCode 当前模型（原生配置）', efforts: ['default'], source: 'builtin'
}

export function executorLabel(kind: ExecutorKind): string {
  return { codex: 'Codex CLI', claude: 'Claude Code', zcode: 'ZCode', opencode: 'OpenCode', gemini: 'Gemini CLI', antigravity: 'Antigravity', cursor: 'Cursor Agent', custom: '自定义 API' }[kind]
}

export function effortLabel(effort: string): string { return effort === 'default' ? '原生默认' : effort }
export function modelLabel(model: string): string { return model === connectorDefaultModelId ? '当前模型（原生配置）' : model === zcodeDefaultModel.id ? 'ZCode 当前模型' : model }
