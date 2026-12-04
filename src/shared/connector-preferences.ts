import type { AppSettings, ExecutorKind, ModelDefinition } from './contracts'

export const connectorEnabled = (settings: Pick<AppSettings,'connectors'>, kind: ExecutorKind) => settings.connectors?.[kind]?.enabled !== false

export function preferredModels(settings: Pick<AppSettings,'connectors'>, kind: ExecutorKind, models: ModelDefinition[]): ModelDefinition[] {
  if (!connectorEnabled(settings,kind)) return []
  const preferences=settings.connectors?.[kind], hidden=new Set(preferences?.hiddenModels), favorites=new Set(preferences?.favoriteModels), order=preferences?.modelOrder??[]
  return models.filter(model=>!hidden.has(model.id)).map((model,index)=>({model,index})).sort((a,b)=>Number(favorites.has(b.model.id))-Number(favorites.has(a.model.id)) || (order.includes(a.model.id)?order.indexOf(a.model.id):order.length+a.index)-(order.includes(b.model.id)?order.indexOf(b.model.id):order.length+b.index)).map(item=>item.model)
}
