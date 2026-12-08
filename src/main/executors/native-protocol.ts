import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, relative } from 'node:path'
import { realpath } from 'node:fs/promises'
import type { ExecuteRequest, ExecuteResult } from './types'
import { StdioRpc, RpcError, initializeAcp, initializeCodex } from './stdio-rpc'
import { hasConnectorEnvironment, redactConnectorOutput } from './connector-context'

export function codexTurnFailure(turn:any):Error {
  if(turn?.status==='interrupted')return new Error('执行器调用已取消')
  const info=turn?.error?.codexErrorInfo
  if(info==='unauthorized')return new Error('Codex authentication required：请重新登录原生账号。')
  if(info==='modelNotFound')return new Error('Codex model not found：请刷新原生模型目录。')
  if(typeof info==='string'&&/usageLimit|SpendLimit|rateLimit|sessionBudget/.test(info))return new Error('Codex quota / rate limit：请检查账号额度或稍后重试。')
  if(info==='sandboxError'||info==='inferenceHookDenied')return new Error('Codex 权限不足：请核对原生客户端的工作区权限。')
  if(info&&typeof info==='object'){
    const status=(Object.values(info)[0] as any)?.httpStatusCode
    if(status===401||status===403)return new Error('Codex authentication required：请核对原生账号授权。')
    if(status===429)return new Error('Codex quota / rate limit：请稍后重试。')
    return new Error('Codex network / API unavailable：请检查原生连接后重试。')
  }
  return new Error('Codex 原生执行未完成，请查看客户端状态')
}

export async function acpPermission(request:ExecuteRequest,params:any) {
  const locations=params?.toolCall?.locations
  const inside=Array.isArray(locations)&&locations.length>0&&locations.every((location:any)=>{
    if(typeof location?.path!=='string'||!isAbsolute(location.path))return false
    const path=relative(request.workspace,location.path)
    return path!== '..'&&!path.startsWith('../')&&!path.startsWith('..\\')&&!isAbsolute(path)
  })
  const option=Array.isArray(params?.options)?params.options.find((value:any)=>value.kind==='allow_once'):undefined
  let canonicalInside=false
  if(inside){
    try{
      const root=await realpath(request.workspace)
      canonicalInside=(await Promise.all(locations.map(async(location:any)=>{
        const target=await realpath(location.path).catch(()=>realpath(dirname(location.path)))
        const path=relative(root,target)
        return path!=='..'&&!path.startsWith('../')&&!path.startsWith('..\\')&&!isAbsolute(path)
      }))).every(Boolean)
    }catch{canonicalInside=false}
  }
  return request.role==='implementer'&&params?.toolCall?.kind==='edit'&&inside&&canonicalInside&&option
    ?{outcome:{outcome:'selected',optionId:option.optionId}}
    :{outcome:{outcome:'cancelled'}}
}

/** Executes through the provider's native protocol while preserving role sandboxing and run cancellation. */
export class NativeProtocolRunner {
  private executions=new Map<string,{runId:string;rpc:StdioRpc;cancel:()=>void}>()
  cancel(runId:string){for(const entry of this.executions.values())if(entry.runId===runId)entry.cancel()}
  async execute(command:string,transport:'app-server'|'acp',request:ExecuteRequest,timeoutMs=60*60_000):Promise<ExecuteResult>{
    const rpc=new StdioRpc(command,transport==='app-server'?['app-server']:['acp','--sandbox'],request.workspace,transport==='acp')
    const id=request.executionId??randomUUID(),phase=request.role==='planner'?'planning':request.role==='reviewer'?'reviewing':'implementing'
    this.executions.set(id,{runId:request.runId,rpc,cancel:()=>rpc.close(new Error('执行器调用已取消'))})
    const protectedOutput=hasConnectorEnvironment()
    const emit=(message:string,kind:'stdout'|'status'='stdout')=>{if(!protectedOutput||kind==='status')request.emit({runId:request.runId,phase,kind,message:redactConnectorOutput(message)})}
    const complete=(result:ExecuteResult)=>{
      result={...result,output:redactConnectorOutput(result.output)}
      if(protectedOutput)request.emit({runId:request.runId,phase,kind:'stdout',message:JSON.stringify({type:'item.completed',item:{type:'agent_message',text:result.output}})+'\n'})
      return result
    }
    try{
      emit(`正在通过 ${transport==='app-server'?'Codex app-server':'ACP'} 连接客户端。`,'status')
      if(transport==='app-server')return complete(await this.codex(rpc,request,emit,timeoutMs))
      try{return complete(await this.acp(rpc,request,emit,timeoutMs))}catch(error){if(error instanceof RpcError&&error.code===-32000)throw new Error('Antigravity authentication required：请完成原生账号登录后重试。');throw error}
    }finally{await rpc.close();this.executions.delete(id)}
  }
  private async codex(rpc:StdioRpc,request:ExecuteRequest,emit:(message:string,kind?:'stdout'|'status')=>void,timeoutMs:number):Promise<ExecuteResult>{
    await initializeCodex(rpc)
    rpc.onRequest=(method)=>{
      if(method.endsWith('/requestApproval'))return{decision:'decline'}
      throw new RpcError(-32601,'未启用此客户端能力')
    }
    const started=await rpc.request('thread/start',{cwd:request.workspace,model:request.model,ephemeral:true,approvalPolicy:'never',sandbox:request.role==='implementer'?'workspace-write':'read-only'})
    const threadId=started.thread?.id
    if(typeof threadId!=='string')throw new Error('Codex 未返回有效线程')
    let output='',usage:ExecuteResult['usage']
    const messages=new Map<string,string>()
    let finish!:(value:ExecuteResult)=>void,fail!:(error:Error)=>void
    const completed=new Promise<ExecuteResult>((resolve,reject)=>{finish=resolve;fail=reject})
    void completed.catch(()=>{})
    // Attach before turn/start: fast providers can finish before its response arrives.
    const unsubscribe=rpc.onNotification((method,params)=>{
      if(params?.threadId!==threadId)return
      if(method==='item/agentMessage/delta'&&typeof params.delta==='string'){
        const key=String(params.itemId??'assistant');messages.set(key,(messages.get(key)??'')+params.delta)
        emit(JSON.stringify({type:'item.updated',item:{type:'agent_message',text:messages.get(key)}})+'\n')
      }
      if(method==='item/completed'&&params.item?.type==='agentMessage'&&typeof params.item.text==='string'){
        messages.set(String(params.item.id??'assistant'),params.item.text);output=params.item.text
      }
      if(method==='thread/tokenUsage/updated'){
        const value=params.tokenUsage?.total
        if(value)usage={inputTokens:Number(value.inputTokens)||0,outputTokens:Number(value.outputTokens)||0}
      }
      if(method==='turn/completed'){
        const turn=params.turn
        if(turn?.status!=='completed'){fail(codexTurnFailure(turn));return}
        output=turn.items?.filter((item:any)=>item.type==='agentMessage').at(-1)?.text||output||[...messages.values()].at(-1)||''
        if(!output.trim()){fail(new Error('Codex 未返回完整回复'));return}
        finish({output,exitCode:0,usage})
      }
    })
    const closed=rpc.onClose(fail)
    const timer=setTimeout(()=>{rpc.close(new Error('Codex 原生执行超时，请重试或检查客户端'))},timeoutMs)
    try{
      await rpc.request('turn/start',{threadId,input:[{type:'text',text:request.prompt}],effort:request.effort})
      return await completed
    }catch(error){fail(error as Error);await completed.catch(()=>{});throw error}
    finally{clearTimeout(timer);unsubscribe();closed()}
  }
  private async acp(rpc:StdioRpc,request:ExecuteRequest,emit:(message:string,kind?:'stdout'|'status')=>void,timeoutMs:number):Promise<ExecuteResult>{
    await initializeAcp(rpc)
    rpc.onRequest=async(method,params)=>{
      if(method==='session/request_permission'){
        const result=await acpPermission(request,params)
        if(result.outcome.outcome==='cancelled')emit('客户端工具请求超出当前自动授权范围，已拒绝；可在原生客户端调整后重试。','status')
        return result
      }
      throw new RpcError(-32601,'未启用此客户端能力')
    }
    const session=await rpc.request('session/new',{cwd:request.workspace,mcpServers:[]},30_000),sessionId=session.sessionId
    if(typeof sessionId!=='string')throw new Error('ACP 未返回有效会话')
    const mode=request.role==='implementer'?'accept-edits':'plan'
    if(!session.modes?.availableModes?.some((value:any)=>value.id===mode))throw new Error('此客户端未提供当前角色需要的安全模式，请更新客户端')
    await rpc.request('session/set_mode',{sessionId,modeId:mode})
    if(request.model!=='connector-default'){
      if(!session.models?.availableModels?.some((model:any)=>model.modelId===request.model))throw new Error('Antigravity model not found：请刷新客户端模型目录')
      await rpc.request('session/set_model',{sessionId,modelId:request.model})
    }
    let output=''
    const unsubscribe=rpc.onNotification((method,params)=>{
      if(method!=='session/update'||params?.sessionId!==sessionId)return
      const update=params.update
      if(update?.sessionUpdate==='agent_message_chunk'&&update.content?.type==='text'&&typeof update.content.text==='string'){
        output+=update.content.text
        emit(JSON.stringify({event:'result',result:{status:'SUCCESS',response:output}})+'\n')
      }
    })
    try{
      const result=await rpc.request('session/prompt',{sessionId,prompt:[{type:'text',text:request.prompt}]},timeoutMs)
      if(result.stopReason!=='end_turn')throw new Error(result.stopReason==='cancelled'?'执行器调用已取消':'ACP 执行未完成，停止原因：'+String(result.stopReason).slice(0,60))
      if(!output.trim())throw new Error('ACP 未返回完整回复')
      return{output,exitCode:0}
    }finally{unsubscribe()}
  }
}
