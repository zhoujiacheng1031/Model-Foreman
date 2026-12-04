import type { AppSettings, ExecutorCapability, ExecutorKind, ModelRuntimeStatus, RoleConfig } from '../../shared/contracts'
import { usesNativeEffort } from '../../shared/executors'
import { customModelIsComplete } from './model-capabilities'
import { connectorEnabled, preferredModels } from '../../shared/connector-preferences'

export const onboardingConnectors: ExecutorKind[] = ['codex', 'antigravity', 'claude', 'cursor', 'opencode', 'gemini', 'zcode', 'custom']
export type ConnectionChoice = Pick<RoleConfig, 'executor' | 'model' | 'effort'>
export const connectionKey = (choice: ConnectionChoice) => `${choice.executor}:${choice.model}:${choice.effort}`

export function suggestedConnector(settings: AppSettings, capabilities: ExecutorCapability[]): ExecutorKind {
  const preferred = settings.roles.planner.executor
  const ready=(kind:ExecutorKind)=>connectorEnabled(settings,kind)&&capabilities.some(c=>c.kind===kind&&c.installed&&c.authenticated===true&&c.connection?.state!=='error')
  if (ready(preferred)) return preferred
  return onboardingConnectors.find(ready)
    ?? onboardingConnectors.find(kind => connectorEnabled(settings,kind)&&capabilities.some(c => c.kind === kind && c.installed))
    ?? (settings.models.custom.some(customModelIsComplete) ? 'custom' : 'codex')
}

export function initialConnection(settings: AppSettings, executor: ExecutorKind): ConnectionChoice {
  const catalog = preferredModels(settings,executor,settings.models[executor] ?? []).filter(model => executor !== 'custom' || customModelIsComplete(model))
  const preferred = settings.roles.planner
  const discovered=catalog.filter(model=>model.source==='discovered')
  const model = catalog.find(model => preferred.executor === executor && model.id === preferred.model&&(settings.onboarding?.status!=='pending'||!discovered.length||model.source!=='builtin')) ?? discovered[0] ?? catalog[0]
  const effort = usesNativeEffort(executor) ? 'default' : executor === 'custom' ? 'medium'
    : model?.efforts.find(effort => preferred.executor === executor && effort === preferred.effort) ?? model?.efforts.find(effort => effort === 'high') ?? model?.efforts[0] ?? 'medium'
  return { executor, model: model?.id ?? '', effort }
}

export function connectionVerified(choice: ConnectionChoice, status?: ModelRuntimeStatus): boolean {
  return Boolean(status?.available && status.kind === choice.executor && status.model === choice.model && status.effort === choice.effort)
}

/** Native metadata can complete setup without a paid prompt; it is not a successful model invocation. */
export function nativeConnectionReady(settings:AppSettings,choice:ConnectionChoice,capabilities:ExecutorCapability[]):boolean {
  return connectorEnabled(settings,choice.executor)&&capabilities.some(cap=>cap.kind===choice.executor&&cap.installed&&cap.authenticated===true&&cap.connection?.state==='connected'&&cap.connection.models.some(model=>model.id===choice.model&&model.efforts.includes(choice.effort)))
}

/** A successful check authorizes only the exact connector/model/effort that was checked. */
export function finishOnboarding(settings: AppSettings, choice: ConnectionChoice | undefined, status: ModelRuntimeStatus | undefined, applyConnection: boolean, skipped = false, capabilities:ExecutorCapability[]=[]): AppSettings {
  if (!skipped && (!choice || !connectionVerified(choice, status)&&!(nativeConnectionReady(settings,choice,capabilities)&&!status))) throw new Error('请先连接当前原生账号，或验证所选模型。')
  const onboarding: NonNullable<AppSettings['onboarding']> = {
    version: 1, status: skipped ? 'skipped' : 'completed', completedAt: new Date().toISOString(),
    ...(!skipped && applyConnection && choice ? { primaryConnector: choice.executor } : {})
  }
  if (skipped || !applyConnection || !choice) return { ...settings, onboarding }
  const role = (current: RoleConfig): RoleConfig => ({ ...current, ...choice, skills: current.executor === choice.executor ? current.skills : [], skillMode: current.executor === choice.executor ? current.skillMode : 'auto' })
  return { ...settings, onboarding, activeWorkflowPresetId: undefined,
    roles: { planner: role(settings.roles.planner), implementer: role(settings.roles.implementer), reviewer: role(settings.roles.reviewer) },
    execution: { maxParallelAgents: 1, agents: [] }
  }
}
