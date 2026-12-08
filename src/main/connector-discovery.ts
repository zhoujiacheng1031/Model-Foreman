import type { ConnectorConnection, Effort, ExecutorCapability, ExecutorKind, ModelDefinition } from '../shared/contracts'
import type { ExecutorRegistry } from './executors/registry'
import { StdioRpc, RpcError, initializeAcp, initializeCodex } from './executors/stdio-rpc'
import { discoverClaudeModelIds } from './executors/claude-model-discovery'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { buildCliEnvironment } from './executors/cli-environment'
import { commandInvocation } from './executors/command-launch'
const execFileAsync=promisify(execFile)

const supportedEfforts = new Set<Effort>(['low','medium','high','xhigh','max'])
export function codexCatalog(values: unknown): ModelDefinition[] {
  if (!Array.isArray(values)) return []
  return values.flatMap(value => {
    const efforts = Array.isArray(value?.supportedReasoningEfforts) ? value.supportedReasoningEfforts.map((item:any)=>item.reasoningEffort).filter((effort:Effort)=>supportedEfforts.has(effort)) : []
    const id = value?.model ?? value?.id
    return typeof id==='string' && id.length<=160 && efforts.length && !value.hidden ? [{id,label:String(value.displayName??id).slice(0,160),efforts:[...new Set(efforts)] as Effort[],source:'discovered' as const}] : []
  }).slice(0,40)
}
export function acpCatalog(session: any): ModelDefinition[] {
  const values = session?.models?.availableModels
  if (!Array.isArray(values)) return []
  return values.flatMap(value=>typeof value?.modelId==='string'&&value.modelId.length<=160?[{id:value.modelId,label:String(value.name??value.modelId).slice(0,160),efforts:['default'] as Effort[],source:'discovered' as const}]:[]).slice(0,39)
}

/** Metadata requests do not send prompts. Authentication failures never become successful connections. */
export async function discoverNativeConnection(capability: ExecutorCapability, workspace: string): Promise<ExecutorCapability> {
  const kind=capability.kind,transport=kind==='codex'?'app-server':kind==='antigravity'?'acp':kind==='zcode'?'desktop':'cli'
  const base:ConnectorConnection={transport,state:'unavailable',models:[],authMethods:[],checkedAt:new Date().toISOString(),message:'先安装客户端，再重新检测。'}
  if(!capability.installed)return {...capability,connection:base}
  let rpc:StdioRpc|undefined
  try {
    if(kind==='codex') {
      rpc=new StdioRpc(capability.executable,['app-server'],workspace,false);await initializeCodex(rpc)
      const account=await rpc.request('account/read',{refreshToken:false})
      const authenticated=!!account.account||account.requiresOpenaiAuth===false
      capability={...capability,authenticated,authenticationMessage:authenticated?'原生账号已登录；模型调用仍按任务预检。':'请登录 Codex 账号。'}
      const models:ModelDefinition[]=[],seen=new Set<string>();let cursor:string|null=null
      do {
        const page:{data:unknown;nextCursor?:string}=await rpc.request('model/list',{limit:100,includeHidden:false,cursor})
        models.push(...codexCatalog(page.data));cursor=typeof page.nextCursor==='string'?page.nextCursor:null
        if(cursor&&seen.has(cursor))break
        if(cursor)seen.add(cursor)
      }while(cursor&&models.length<40)
      const accountLabel=account.account?.type==='chatgpt'?'ChatGPT 账号':account.account?.type==='apiKey'?'API Key':authenticated?'原生服务账号':undefined
      return {...capability,authenticated,authenticationMessage:authenticated?'原生账号已登录；模型调用仍按任务预检。':'请登录 Codex 账号。',connection:{...base,state:authenticated?'connected':'login_required',accountLabel,models:models.slice(0,40),message:authenticated?'已连接 Codex app-server；目录由当前客户端提供。':'请完成原生账号登录后重新检测。'}}
    }
    if(kind==='antigravity') {
      rpc=new StdioRpc(capability.executable,['acp','--sandbox'],workspace)
      const init=await initializeAcp(rpc)
      base.authMethods=Array.isArray(init.authMethods)?init.authMethods.map((item:any)=>String(item.name??item.id).slice(0,120)).slice(0,12):[]
      const session=await rpc.request('session/new',{cwd:workspace,mcpServers:[]},30_000)
      if(typeof session.sessionId!=='string')throw new Error('ACP 未返回有效会话')
      if(init.agentCapabilities?.sessionCapabilities?.close)await rpc.request('session/close',{sessionId:session.sessionId}).catch(()=>{})
      return {...capability,authenticated:true,authenticationMessage:'原生 ACP 会话已通过认证。',connection:{...base,state:'connected',models:acpCatalog(session),message:'ACP 会话已就绪，模型目录由当前账号提供。'}}
    }
    let models:ModelDefinition[]=kind==='claude'?(await discoverClaudeModelIds(undefined,workspace)).map(id=>({id,label:id,efforts:['low','medium','high'] as Effort[],source:'discovered' as const})):[]
    if(kind==='opencode'){
      const env=buildCliEnvironment(process.env,[capability.executable]),command=commandInvocation(capability.executable,['models',...(Number(capability.version.match(/\d+/)?.[0])>=2?['--pure']:[])],env)
      const {stdout}=await execFileAsync(command.command,command.args,{cwd:workspace,env,windowsVerbatimArguments:command.windowsVerbatimArguments,timeout:15_000,maxBuffer:1_000_000})
      models=[...new Set(stdout.split(/\r?\n/).map(line=>line.trim()).filter(line=>/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./:-]+$/.test(line)&&line.length<=160))].slice(0,39).map(id=>({id,label:id,efforts:['default'],source:'discovered'}))
    }
    return {...capability,connection:{...base,state:capability.authenticated===false?'login_required':capability.authenticated===true?'connected':'unavailable',models,message:capability.authenticationMessage||'沿用原生客户端认证；模型调用需验证。'}}
  } catch(error) {
    const authentication=error instanceof RpcError&&error.code===-32000
    return {...capability,...(authentication?{authenticated:false,authenticationMessage:'原生客户端需要重新登录。'}:{}),connection:{...base,state:authentication?'login_required':'error',message:authentication?'原生账号尚未登录，请登录后重试。':'原生连接未完成。请检查客户端版本、账号和网络后重试；现有配置已保留。'}}
  } finally {await rpc?.close()}
}

export class ConnectorDiscovery {
  private pending=new Map<string,Promise<ExecutorCapability>>()
  constructor(private registry:ExecutorRegistry){}
  async discover(kind:ExecutorKind,workspace:string) {
    const key=kind+'\0'+workspace+'\0'+this.registry.configurationKey(kind),existing=this.pending.get(key)
    if(existing)return existing
    const operation=this.registry.withConfiguration(kind,async()=>{const executor=this.registry.get(kind),capability=await executor.probe();return discoverNativeConnection({kind,...capability,authenticationMessage:capability.authenticationMessage??''},workspace)})
    this.pending.set(key,operation)
    try{return await operation}finally{if(this.pending.get(key)===operation)this.pending.delete(key)}
  }
}
