import { AsyncLocalStorage } from 'node:async_hooks'
import type { ConnectorPreferences, ExecutorKind } from '../../shared/contracts'

const context=new AsyncLocalStorage<{kind:ExecutorKind;preferences:ConnectorPreferences}>()
const commands:Partial<Record<ExecutorKind,string[]>>={codex:['codex'],claude:['claude'],antigravity:['agy'],opencode:['opencode'],gemini:['gemini'],cursor:['agent','cursor-agent'],zcode:['zcode']}

export function withConnectorContext<T>(kind:ExecutorKind,preferences:ConnectorPreferences|undefined,operation:()=>T):T {
  if(context.getStore()?.kind===kind)return operation()
  return context.run({kind,preferences:structuredClone(preferences??{enabled:true})},operation)
}
export function connectorExecutable(command:string):string|undefined {
  const current=context.getStore()
  return current&&commands[current.kind]?.includes(command)?current.preferences.binaryPath?.trim()||undefined:undefined
}
export function connectorEnvironment():NodeJS.ProcessEnv {
  const current=context.getStore()
  if(!current)return {}
  return {...current.preferences.environment,...(current.kind==='codex'&&current.preferences.homePath?{CODEX_HOME:current.preferences.homePath}:{})}
}
export function connectorProtocolArguments(args:string[]):string[] {
  const current=context.getStore()
  return current?.kind==='codex'&&args[0]==='app-server'?[...args,...(current.preferences.launchArgs??[])]:args
}

export function hasConnectorEnvironment():boolean { return !!Object.keys(context.getStore()?.preferences.environment??{}).length }
export function redactConnectorOutput(text:string):string {
  for(const value of Object.values(context.getStore()?.preferences.environment??{}))if(value.length>=4)text=text.replaceAll(value,'••••')
  return text
}
