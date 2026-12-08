import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { buildCliEnvironment } from './cli-environment'
import { commandInvocation } from './command-launch'
import { terminateProcessTree } from './process-tree'
import { connectorProtocolArguments } from './connector-context'

export class RpcError extends Error {
  constructor(readonly code: number, message: string) { super(message) }
}
type Frame = { id?: number | string; method?: string; params?: any; result?: any; error?: { code: number; message: string } }

/** One private stdio connection per operation; no ports, credential copying or shared sessions. */
export class StdioRpc {
  readonly child: ChildProcessWithoutNullStreams
  private sequence = 0
  private buffer = ''
  private ended?: Error
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private listeners = new Set<(method: string, params: any) => void>()
  private closeListeners = new Set<(error: Error) => void>()
  onRequest?: (method: string, params: any) => unknown | Promise<unknown>
  constructor(command: string, args: string[], cwd: string, private readonly jsonrpc = true) {
    const env = buildCliEnvironment(process.env, [command]), invocation = commandInvocation(command, connectorProtocolArguments(args), env)
    this.child = spawn(invocation.command, invocation.args, { cwd, env, windowsVerbatimArguments: invocation.windowsVerbatimArguments, detached: process.platform !== 'win32', windowsHide: true, stdio: ['pipe','pipe','pipe'] })
    const decoder = new StringDecoder('utf8')
    this.child.stdout.on('data', (chunk: Buffer) => {
      this.buffer += decoder.write(chunk)
      if (this.buffer.length > 8_000_000) { this.close(new Error('客户端协议消息过大')); return }
      const lines = this.buffer.split('\n'); this.buffer = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) this.read(line)
    })
    // Stderr may contain account/provider details. Never forward raw diagnostics to the renderer.
    this.child.stderr.resume()
    this.child.stdin.on('error', () => this.close(new Error('客户端协议输入已关闭')))
    this.child.on('error', () => this.close(new Error('无法启动客户端原生协议服务，请检查安装与执行路径')))
    this.child.on('close', () => this.finish(this.ended ?? new Error('客户端原生协议服务已退出')))
  }
  private write(value: Frame) {
    if (this.ended) throw this.ended
    this.child.stdin.write(JSON.stringify({ ...(this.jsonrpc ? {jsonrpc:'2.0'} : {}), ...value })+'\n')
  }
  request<T = any>(method: string, params: unknown, timeout = 20_000): Promise<T> {
    if (this.ended) return Promise.reject(this.ended)
    const id = ++this.sequence
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`客户端原生协议超时：${method}`)) }, timeout)
      this.pending.set(id, {resolve,reject,timer})
      try { this.write({id,method,params}) } catch (error) { clearTimeout(timer);this.pending.delete(id);reject(error) }
    })
  }
  notify(method: string, params: unknown) { this.write({method,params}) }
  onNotification(listener: (method: string, params: any) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  onClose(listener: (error: Error) => void) { if(this.ended)listener(this.ended);else this.closeListeners.add(listener);return()=>{this.closeListeners.delete(listener)} }
  private read(line: string) {
    let frame: Frame
    try { frame = JSON.parse(line) } catch { this.close(new Error('客户端返回了无效的原生协议消息')); return }
    if (!frame || typeof frame !== 'object') { this.close(new Error('客户端协议消息格式无效')); return }
    if (frame.method) {
      if (frame.id !== undefined) {
        void Promise.resolve().then(() => {
          if (!this.onRequest) throw new RpcError(-32601,'此客户端能力未启用')
          return this.onRequest(frame.method!,frame.params)
        }).then(result => { if(!this.ended)this.write({id:frame.id,result:result??{}}) }, error => { if(!this.ended)this.write({id:frame.id,error:{code:error instanceof RpcError?error.code:-32603,message:'客户端请求未获允许'}}) })
      } else for (const listener of this.listeners) {
        try { listener(frame.method, frame.params) } catch { this.close(new Error('客户端事件处理失败')) }
      }
    } else if (typeof frame.id === 'number') {
      const pending = this.pending.get(frame.id)
      if (!pending) return
      clearTimeout(pending.timer); this.pending.delete(frame.id)
      if (frame.error) pending.reject(new RpcError(frame.error.code, `原生协议请求失败：${frame.error.code}`))
      else if ('result' in frame) pending.resolve(frame.result)
      else pending.reject(new Error('客户端协议响应缺少结果'))
    }
  }
  close(error = new Error('客户端连接已关闭')) { this.finish(error);return terminateProcessTree(this.child) }
  private finish(error: Error) {
    if (this.ended) return
    this.ended = error
    for (const value of this.pending.values()) { clearTimeout(value.timer);value.reject(error) }
    this.pending.clear()
    for (const listener of this.closeListeners) listener(error)
    this.closeListeners.clear();this.listeners.clear()
  }
}

export async function initializeCodex(rpc: StdioRpc) {
  await rpc.request('initialize',{clientInfo:{name:'model_foreman',version:'1.0.0'},capabilities:{experimentalApi:false}})
  rpc.notify('initialized',{})
}
export async function initializeAcp(rpc: StdioRpc) {
  const result = await rpc.request('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'model-foreman',version:'1.0.0'}})
  if (result.protocolVersion !== 1) throw new Error('客户端 ACP 协议版本不兼容，请更新客户端')
  return result
}
