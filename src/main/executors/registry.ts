import type { ConnectorPreferences, ExecutorKind } from '../../shared/contracts'
import { withConnectorContext } from './connector-context'
import { createHash } from 'node:crypto'
import type { AgentExecutor } from './types'
import { ClaudeExecutor } from './claude'
import { CodexExecutor } from './codex'
import { ZcodeExecutor } from './zcode'
import { NativeCliExecutor } from './native-cli'
import { additionalCliKinds } from '../../shared/executors'
import type { ExecuteRequest, ExecuteResult } from './types'

export interface ExecutionGuard {
  assertCanExecute(runId: string): void
  execute(request: ExecuteRequest, next: () => Promise<ExecuteResult>): Promise<ExecuteResult>
}

export function defaultExecutors(): AgentExecutor[] {
  return [new CodexExecutor(), new ClaudeExecutor(), new ZcodeExecutor(), ...additionalCliKinds.map(kind => new NativeCliExecutor(kind))]
}

export class ExecutorRegistry {
  private readonly executors: Map<ExecutorKind, AgentExecutor>
  private guard?: ExecutionGuard
  private maintenanceBlocker?: (kind: ExecutorKind) => boolean
  private preferences: (kind:ExecutorKind)=>ConnectorPreferences|undefined = ()=>undefined
  setConnectorPreferences(read:(kind:ExecutorKind)=>ConnectorPreferences|undefined) { this.preferences=read }
  withConfiguration<T>(kind:ExecutorKind,operation:()=>T):T { return withConnectorContext(kind,this.preferences(kind),operation) }
  configurationKey(kind:ExecutorKind):string {
    const value=this.preferences(kind)
    return createHash('sha256').update(JSON.stringify([value?.enabled??true,value?.binaryPath??'',value?.homePath??'',value?.launchArgs??[],value?.environment??{}])).digest('hex')
  }
  setMaintenanceBlocker(blocker: (kind: ExecutorKind) => boolean) { this.maintenanceBlocker = blocker }
  private assertAvailable(kind: ExecutorKind) {
    if(this.preferences(kind)?.enabled===false)throw new Error('此连接器已停用，请在连接器管理中启用后重试。')
    if (this.maintenanceBlocker?.(kind)) throw new Error('此客户端正在更新，请等待完成后重试。')
  }
  setExecutionGuard(guard: ExecutionGuard) { this.guard = guard }
  assertCanExecute(runId: string) { this.guard?.assertCanExecute(runId) }

  constructor(executors: AgentExecutor[] = defaultExecutors()) {
    this.executors = new Map(executors.map((executor) => [executor.kind, executor]))
  }

  get(kind: ExecutorKind): AgentExecutor {
    const executor = this.executors.get(kind)
    if (!executor) throw new Error(`未知执行器：${kind}`)
    return {
      kind: executor.kind, probe: () => this.withConfiguration(kind,()=>executor.probe()), cancel: id => executor.cancel(id),
      ...(executor.preflight ? { preflight: async (request: import('./types').ModelPreflightRequest) => { this.assertAvailable(kind); return this.withConfiguration(kind,()=>executor.preflight!(request)) } } : {}),
      execute: async request => { this.assertAvailable(kind); return this.withConfiguration(kind,()=>this.guard ? this.guard.execute(request, () => executor.execute(request)) : executor.execute(request)) }
    }
  }

  all(): AgentExecutor[] { return [...this.executors.keys()].map(kind=>this.get(kind)) }

  cancel(runId: string): void {
    for (const executor of this.executors.values()) executor.cancel(runId)
  }
}
