import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { connectorDefaultModelId, executorLabel, type AdditionalCliKind } from '../../shared/executors'
import { ProcessExecutor } from './process-executor'
import type { AgentExecutor, ExecuteRequest, ExecuteResult, ModelPreflightRequest } from './types'
import { resolveExecutable } from './executable-locator'
import { buildCliEnvironment } from './cli-environment'
import { commandInvocation } from './command-launch'
import { NativeProtocolRunner } from './native-protocol'

const execFileAsync = promisify(execFile)
const preflightPrompt = 'Reply exactly OK. Do not inspect files, modify files, run commands, or use tools.'

/** Each CLI owns its authentication and reasoning configuration; no credentials are imported. */
export class NativeCliExecutor extends ProcessExecutor implements AgentExecutor {
  private readonly protocol = new NativeProtocolRunner()
  private openCodeMajor = 1
  constructor(readonly kind: AdditionalCliKind, private readonly locate: () => string = () => resolveNativeExecutable(kind)) { super() }
  private get executable() { return this.locate() }
  async probe() {
    const executable = this.executable, env = buildCliEnvironment(process.env, [executable])
    try {
      const invocation = commandInvocation(executable, ['--version'], env)
      const result = await execFileAsync(invocation.command, invocation.args, { env, windowsVerbatimArguments: invocation.windowsVerbatimArguments, timeout:8000 })
      if (this.kind === 'opencode') this.openCodeMajor = Number((result.stdout || result.stderr).match(/\b(\d+)\./)?.[1] ?? 1)
      if(this.kind==='cursor'){
        try{
          const command=commandInvocation(executable,['status','--format','json'],env)
          const status=JSON.parse((await execFileAsync(command.command,command.args,{env,windowsVerbatimArguments:command.windowsVerbatimArguments,timeout:8000})).stdout)
          if(typeof status.isAuthenticated==='boolean')return{installed:true,executable,version:(result.stdout||result.stderr).trim(),authenticated:status.isAuthenticated,authenticationMessage:status.isAuthenticated?'Cursor 原生账号已登录；模型调用仍需预检。':'Cursor 尚未登录，请运行 agent login。'}
        }catch{/* Older clients may not expose a structured status; keep authentication unknown. */}
      }
      return { installed:true, executable, version:(result.stdout || result.stderr).trim(), authenticationMessage:`${executorLabel(this.kind)} 已安装；认证和当前模型由实际模型预检确认。` }
    } catch {
      return { installed:false, executable, version:'未安装', authenticationMessage:`未检测到 ${executorLabel(this.kind)} CLI；桌面应用的启动命令不能替代 Agent CLI。` }
    }
  }
  execute(request: ExecuteRequest) {
    if (request.effort !== 'default') return Promise.reject(new Error('Unsupported reasoning effort：此连接器沿用原生默认设置。'))
    if (this.kind === 'antigravity') return this.protocol.execute(this.executable,'acp',request)
    const invocation = nativeCliInvocation(this.kind, request.model, request.role === 'implementer', request.prompt)
    if (this.kind === 'opencode' && this.openCodeMajor >= 2) invocation.args.unshift('--standalone')
    return this.runProcess(this.executable, invocation.args, { ...request, prompt:invocation.input }).catch(error => { throw new Error(nativeCliFailure(this.kind, error instanceof Error ? error.message : String(error))) })
  }
  cancel(runId:string) { super.cancel(runId);this.protocol.cancel(runId) }
  preflight(request: ModelPreflightRequest) {
    if (request.effort !== 'default') return Promise.reject(new Error('Unsupported reasoning effort：此连接器沿用原生默认设置。'))
    if(this.kind==='antigravity')return this.protocol.execute(this.executable,'acp',{...request,runId:'preflight',role:'planner',prompt:preflightPrompt,emit(){}},45_000).then(()=>{})
    const invocation = nativeCliInvocation(this.kind, request.model, false, preflightPrompt)
    if (this.kind === 'opencode' && this.openCodeMajor >= 2) invocation.args.unshift('--standalone')
    return this.runPreflightProcess(this.executable, invocation.args, request.workspace, invocation.input, {}, output => { parseNativeOutput(this.kind, output) }).catch(error => { throw new Error(nativeCliFailure(this.kind, error instanceof Error ? error.message : String(error))) })
  }
  protected extractOutput(raw: string): string { return parseNativeOutput(this.kind, raw).output }
  protected extractUsage(raw: string): ExecuteResult['usage'] { return parseNativeOutput(this.kind, raw).usage }
}

export function resolveNativeExecutable(kind: AdditionalCliKind): string {
  if (kind === 'cursor') {
    const legacy = resolveExecutable('cursor-agent')
    return legacy !== 'cursor-agent' ? legacy : resolveExecutable('agent')
  }
  return resolveExecutable(kind === 'antigravity' ? 'agy' : kind)
}

export function nativeCliInvocation(kind: AdditionalCliKind, model: string, write: boolean, prompt: string) {
  const pinnedModel = model === connectorDefaultModelId ? [] : ['--model', model]
  if (kind === 'opencode') return { args:['run','--format','json','--agent',write ? 'build' : 'plan', ...pinnedModel, ...(write ? ['--auto'] : [])], input:prompt }
  if (kind === 'gemini') return { args:['--prompt','Follow the instructions supplied on stdin.','--output-format','json','--skip-trust','--approval-mode',write ? 'auto_edit' : 'plan', ...pinnedModel], input:prompt }
  if (kind === 'cursor') return { args:['--print','--output-format','json','--workspace', '.', '--trust','--sandbox','enabled', ...(write ? ['--force'] : ['--mode','plan']), ...pinnedModel], input:prompt }
  return { args:['--input-format','stream-json','--output-format','stream-json','--mode',write ? 'accept-edits' : 'plan', ...pinnedModel], input:JSON.stringify({event:'user',message:{content:prompt}})+'\n' }
}

type Json = Record<string, any>
function records(raw: string): Json[] {
  try { const value=JSON.parse(raw); if (value && typeof value === 'object' && !Array.isArray(value)) return [value] } catch { /* NDJSON */ }
  return raw.split(/\r?\n/).flatMap(line => { try { const value=JSON.parse(line); return value && typeof value==='object' && !Array.isArray(value) ? [value] : [] } catch { return [] } })
}
const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0

/** Fail closed on CLI error envelopes, missing terminal results and non-JSON chatter. */
export function parseNativeOutput(kind: AdditionalCliKind, raw: string): Pick<ExecuteResult,'output'|'usage'> {
  const events=records(raw), text:string[]=[]
  let inputTokens=0, outputTokens=0, costUsd=0, hasUsage=false, complete=false
  for (const event of events) {
    const value = kind === 'antigravity' && event.event === 'result' ? event.result : event
    if (!value || typeof value !== 'object') continue
    if (event.type === 'error' || value.error || value.is_error || value.subtype && value.subtype !== 'success' || value.status === 'ERROR' || value.status === 'FAILED' || kind === 'antigravity' && event.event === 'result' && value.status !== 'SUCCESS') {
      const error = value.error ?? event.error
      throw new Error(nativeCliFailure(kind, typeof error === 'string' ? error : error?.message ?? error?.data?.message ?? String(value.status ?? 'CLI error')))
    }
    if (kind === 'opencode') {
      if (event.type === 'text' && typeof event.part?.text === 'string') text.push(event.part.text)
      if (event.type === 'step_finish') {
        if (event.part?.reason === 'stop') complete=true
        const tokens=event.part?.tokens
        if (tokens) { hasUsage=true; inputTokens+=count(tokens.input)+count(tokens.cache?.read)+count(tokens.cache?.write); outputTokens+=count(tokens.output) }
        costUsd+=count(event.part?.cost)
      }
    } else {
      const response = kind === 'cursor' ? value.result : value.response
      if (typeof response === 'string') { text.push(response); complete=true }
      const usage=value.usage
      if (usage) { hasUsage=true; inputTokens+=count(usage.input_tokens); outputTokens+=count(usage.output_tokens); costUsd+=count(value.total_cost_usd) }
      if (kind === 'gemini' && value.stats?.models) {
        hasUsage=true
        for (const model of Object.values(value.stats.models) as Json[]) { inputTokens+=count(model.tokens?.prompt); outputTokens+=count(model.tokens?.candidates)+count(model.tokens?.thoughts) }
      }
    }
  }
  const output=text.join('\n').trim()
  if (!complete || !output) throw new Error(`${executorLabel(kind)} 未返回完整的结构化结果；请检查 CLI 版本与原生连接配置。`)
  return { output, usage:hasUsage || costUsd ? {inputTokens,outputTokens,...(costUsd ? {costUsd} : {})} : undefined }
}

/** Keep actionable failure categories, never echo credentials or arbitrary provider payloads. */
export function nativeCliFailure(kind: AdditionalCliKind, raw: string): string {
  if (/已取消/.test(raw)) return '执行器调用已取消'
  const name=executorLabel(kind)
  if (/model.+(?:not found|does not exist|unknown|unavailable)|unsupported model|invalid model/i.test(raw)) return `${name} model not found：请核对原生客户端的模型 ID。`
  if (/reasoning effort|推理设置/.test(raw)) return `${name} unsupported reasoning effort：请选择原生默认。`
  if (/429|rate.?limit|quota|credit|billing|insufficient/i.test(raw)) return `${name} quota / rate limit：请检查额度或稍后重试。`
  if (/unauthori[sz]ed|authentication|auth method|auth type|not logged in|login required|invalid.+(?:token|key)/i.test(raw)) return `${name} authentication required：请先在原生 CLI 完成登录。`
  if (/timed? ?out|超时|econn|enotfound|network|fetch failed|service unavailable|502|503|504/i.test(raw)) return `${name} network / API unavailable：请检查网络和服务状态。`
  if (/permission|denied|授权|权限/i.test(raw)) return `${name} 权限不足：请在原生客户端核对当前工作区的工具权限。`
  return `${name} 未返回完整的有效结果；请核对 CLI 版本和原生配置。`
}
