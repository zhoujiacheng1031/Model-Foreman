import type { AppSettings, ExecutorCapability, ExecutorKind } from '../../shared/contracts'

/** Native catalogs supplement saved choices; a refresh never rewrites role assignments or credentials. */
export function mergeNativeCatalog(settings:AppSettings,capabilities:ExecutorCapability[]):AppSettings {
  let models=settings.models
  for(const capability of capabilities){
    const incoming=capability.connection?.models
    if(!incoming||capability.kind==='custom'||capability.kind==='zcode'||capability.connection?.state!=='connected'||!incoming.length&&capability.connection.transport==='cli')continue
    const kind=capability.kind as ExecutorKind,original=models[kind],seen=new Set(incoming.map(model=>model.id))
    const referenced=new Set([settings.roles.planner,settings.roles.implementer,settings.roles.reviewer,...(settings.execution?.agents??[]),...(settings.workflowPresets??[]).flatMap(preset=>[...Object.values(preset.roles),...preset.execution.agents])].filter(role=>role.executor===kind).map(role=>role.model))
    const retained=original.filter(model=>!seen.has(model.id)&&(model.source==='custom'||referenced.has(model.id)))
    const combined=[...incoming.slice(0,Math.max(0,40-retained.length)),...retained].slice(0,40)
    if(JSON.stringify(original)!==JSON.stringify(combined))models={...models,[kind]:combined}
  }
  return models===settings.models?settings:{...settings,models}
}
