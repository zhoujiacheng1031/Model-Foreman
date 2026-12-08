import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AgentExecutor, ExecuteRequest, ModelPreflightRequest } from './types'
import { ProcessExecutor } from './process-executor'
import { resolveExecutable } from './executable-locator'
import { buildCliEnvironment } from './cli-environment'
import { commandInvocation } from './command-launch'
import { NativeProtocolRunner } from './native-protocol'

const execFileAsync = promisify(execFile)

export class CodexExecutor extends ProcessExecutor implements AgentExecutor {
  private readonly protocol = new NativeProtocolRunner()
  readonly kind = 'codex' as const
  private get executable() { return resolveExecutable(this.kind) }

  async probe() {
    const executable = this.executable
    const env = buildCliEnvironment(process.env, [executable])
    try {
      const version = commandInvocation(executable, ['--version'], env)
      const { stdout } = await execFileAsync(version.command, version.args, { env, windowsVerbatimArguments: version.windowsVerbatimArguments, timeout: 4000 })
      try {
        const login = commandInvocation(executable, ['login', 'status'], env)
        const status = await execFileAsync(login.command, login.args, { env, windowsVerbatimArguments: login.windowsVerbatimArguments, timeout: 4000 })
        const message = `${status.stdout}\n${status.stderr}`.trim()
        const authenticated = codexAuthenticationStatus(message)
        return { installed: true, executable, version: stdout.trim(), authenticated,
          authenticationMessage: authenticated ? 'Codex 原生账号已登录。' : authenticated===false?'CLI 已安装，但尚未登录':'CLI 已安装，认证状态待确认。' }
      } catch (error) {
        const message = processErrorOutput(error)
        return { installed: true, executable, version: stdout.trim(), authenticated: codexAuthenticationStatus(message,false),
          authenticationMessage: 'CLI 已安装，登录状态需通过原生连接重新确认。' }
      }
    } catch {
      return { installed: false, executable, version: '未安装', authenticated: false, authenticationMessage: '未检测到独立安装的 Codex CLI' }
    }
  }

  execute(request: ExecuteRequest) {
    return this.protocol.execute(this.executable,'app-server',request)
  }
  cancel(runId:string) { super.cancel(runId);this.protocol.cancel(runId) }

  preflight(request: ModelPreflightRequest) {
    return this.protocol.execute(this.executable,'app-server',{...request,runId:'preflight',role:'planner',prompt:'Reply exactly OK. Do not inspect files and do not use tools.',emit(){}},45_000).then(()=>{})
  }

  protected extractOutput(raw: string): string {
    const lines = raw.trim().split('\n')
    const messages: string[] = []
    for (const line of lines) {
      try {
        const event = JSON.parse(line) as Record<string, unknown>
        const item = event.item as Record<string, unknown> | undefined
        if (item?.type === 'agent_message' && typeof item.text === 'string') messages.push(item.text)
        if (event.type === 'message' && typeof event.message === 'string') messages.push(event.message)
      } catch { /* raw CLI chatter is still preserved in the event log */ }
    }
    return messages.at(-1) ?? raw.trim()
  }
}

export function codexAuthenticationStatus(message:string,successful=true):boolean|undefined {
  if(/not logged in|not authenticated|login required/i.test(message))return false
  return successful&&/logged in/i.test(message)?true:undefined
}

function processErrorOutput(error: unknown): string {
  if (!error || typeof error !== 'object') return ''
  const value = error as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string }
  return `${value.stdout ?? ''}\n${value.stderr ?? ''}`.trim() || value.message || ''
}
