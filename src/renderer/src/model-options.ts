import type { AppSettings, Effort, ExecutorCapability, ExecutorKind, ModelCapabilityScan, ModelDefinition, RoleConfig } from '../../shared/contracts'
import { executorLabel, modelLabel, usesNativeEffort } from '../../shared/executors'
import { executorReadiness, modelReadiness } from './runtime-readiness'

export interface ModelChoice { executor: ExecutorKind; definition: ModelDefinition; note?: string; connection?: ReturnType<typeof executorReadiness> }
export interface ModelFamily { key: string; label: string; namespace: string; choices: ModelChoice[] }
export interface ModelConnectorGroup { executor: ExecutorKind; families: ModelFamily[]; count: number; connection?: ReturnType<typeof executorReadiness> }
export function describeModelChoice(settings: AppSettings, capabilities: ExecutorCapability[], scan: ModelCapabilityScan | null, executor: ExecutorKind, definition: ModelDefinition): ModelChoice {
  const source = definition.source === 'discovered' ? '原生目录' : definition.source === 'custom' ? '手工配置' : '内置型号'
  return { executor, definition, connection: executorReadiness(executor, capabilities), note: `${modelReadiness(settings, capabilities, scan, executor, definition.id).label} · ${source}` }
}
export function modelChoiceIsCurrent(choice:ModelChoice,value:{executor:ExecutorKind;model:string}):boolean {
  return choice.executor===value.executor&&choice.definition.id===value.model
}

export function modelEfforts(executor:ExecutorKind,definition?:ModelDefinition):Effort[] {
  return usesNativeEffort(executor)?['default']:[...new Set(definition?.efforts??[])]
}

export function configForModel(previous:RoleConfig,choice:ModelChoice):RoleConfig {
  const efforts=modelEfforts(choice.executor,choice.definition)
  const effort=efforts.includes(previous.effort)?previous.effort:efforts.includes('medium')?'medium':efforts[0]??previous.effort
  return {...previous,executor:choice.executor,model:choice.definition.id,effort}
}

/** Group catalog entries for display only; IDs and provider namespaces remain untouched. */
export function modelFamily(choice: ModelChoice): Omit<ModelFamily, 'choices'> {
  const identity = choice.executor === 'custom' && choice.definition.remoteModel ? choice.definition.remoteModel : choice.definition.id
  const parts = identity.split('/'), id = parts.pop() ?? '', namespace = parts.join('/')
  let label = '其他模型'
  const gpt = id.match(/^gpt[-_ ]?(\d+(?:\.\d+)?)(?:[-_ ]|$)/i)
  const claude = id.match(/^claude[-_ ](opus|sonnet|haiku)(?:[-_ ]|$)/i) ?? id.match(/^claude[-_ ]\d+(?:[.-]\d+)?[-_ ](opus|sonnet|haiku)(?:[-_ ]|$)/i)
  const gemini = id.match(/^gemini[-_ ](\d+(?:\.\d+)?)(?:[-_ ]|$)/i)
  const deepseek = id.match(/^deepseek[-_ ](v\d+(?:\.\d+)?|r\d+)(?:[-_ ]|$)/i)
  const glm = id.match(/^glm[-_ ](\d+(?:\.\d+)?)(?:[-_ ]|$)/i)
  if (gpt) label = `GPT-${gpt[1]}`
  else if (claude) label = `Claude ${claude[1][0].toUpperCase()}${claude[1].slice(1).toLowerCase()}`
  else if (gemini) label = `Gemini ${gemini[1]}`
  else if (deepseek) label = `DeepSeek ${deepseek[1].toUpperCase()}`
  else if (glm) label = `GLM-${glm[1]}`
  else if (['connector-default','native-default'].includes(id)) label = '原生配置'
  return { key: JSON.stringify([namespace,label]), label, namespace }
}

export function groupModelChoices(choices: ModelChoice[]): ModelConnectorGroup[] {
  const groups: ModelConnectorGroup[] = []
  for (const choice of choices) {
    let group = groups.find(item => item.executor === choice.executor)
    if (!group) { group = { executor: choice.executor, families: [], count: 0, connection: choice.connection }; groups.push(group) }
    if (group.families.some(family => family.choices.some(item => item.definition.id === choice.definition.id))) continue
    const info = modelFamily(choice)
    let family = group.families.find(item => item.key === info.key)
    if (!family) { family = {...info, choices: []}; group.families.push(family) }
    family.choices.push(choice); group.count++
  }
  return groups
}

export function modelChoiceLabel(choice: ModelChoice): string {
  if (['connector-default','native-default'].includes(choice.definition.id)) return '当前模型（原生配置）'
  return choice.definition.label || modelLabel(choice.definition.id)
}

export function modelVariantLabel(choice: ModelChoice): string {
  const family = modelFamily(choice)
  const label = choice.definition.label === choice.definition.id ? choice.definition.id.split('/').at(-1)! : modelChoiceLabel(choice)
  if (family.label === '其他模型' || family.label === '原生配置') return label
  // Strip a known family prefix only when it is present in the saved display label.
  const comparable = (value: string) => value.toLowerCase().replace(/[\s_-]/g,'')
  for (let length = 1; length <= label.length; length++) {
    if (comparable(label.slice(0,length)) !== comparable(family.label)) continue
    if (/^[\p{L}\p{N}]/u.test(label.slice(length))) continue
    const variant = label.slice(length).replace(/^[\s·:/_-]+/,'')
    if (variant) return variant
  }
  return label
}

export function modelChoicePath(choice: ModelChoice): string {
  return `${executorLabel(choice.executor)} · ${modelChoiceLabel(choice)}`
}

const searchable = (value: string) => value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
export function modelChoiceMatches(choice: ModelChoice, query: string): boolean {
  const text = searchable(`${choice.executor} ${executorLabel(choice.executor)} ${choice.definition.id} ${choice.definition.label} ${choice.definition.remoteModel ?? ''} ${modelFamily(choice).label}`)
  return query.trim().split(/[\s/_-]+/).filter(Boolean).every(token => text.includes(searchable(token)))
}
