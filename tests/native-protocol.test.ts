import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { NativeProtocolRunner, acpPermission, codexTurnFailure } from '../src/main/executors/native-protocol'
import { StdioRpc } from '../src/main/executors/stdio-rpc'
import { acpCatalog, codexCatalog, discoverNativeConnection } from '../src/main/connector-discovery'
import { mergeNativeCatalog } from '../src/renderer/src/connector-catalog'
import { defaultSettings } from '../src/main/storage/database'
import { codexAuthenticationStatus } from '../src/main/executors/codex'
import type { ExecuteRequest } from '../src/main/executors/types'

const folders:string[]=[]
afterEach(async()=>{await Promise.all(folders.splice(0).map(path=>rm(path,{recursive:true,force:true})))})
async function fixture(options:Record<string,unknown>={}){
  const root=await mkdtemp(join(tmpdir(),'foreman-protocol-'));folders.push(root)
  const log=join(root,'requests.jsonl'),file=join(root,'server.cjs')
  const script=`#!/usr/bin/env node
const fs=require('node:fs'),readline=require('node:readline'),options=${JSON.stringify(options)},log=${JSON.stringify(log)};
const send=value=>process.stdout.write(JSON.stringify(value)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const f=JSON.parse(line);fs.appendFileSync(log,JSON.stringify(f)+'\\n');if(f.id===undefined)return;
const result=value=>send({jsonrpc:'2.0',id:f.id,result:value});
if(f.method==='initialize')return result({protocolVersion:1,authMethods:[{id:'native',name:'原生账号'}]});
if(f.method==='account/read')return result({requiresOpenaiAuth:true,account:{type:'chatgpt',email:'private@example.test',accessToken:'never-forward',planType:'plus'}});
if(f.method==='model/list')return result({data:[{id:'native-model',displayName:'Native model',supportedReasoningEfforts:[{reasoningEffort:'high'},{reasoningEffort:'ultra'}]}],nextCursor:null});
if(f.method==='thread/start')return result({thread:{id:'thread-1'}});
if(f.method==='turn/start'){if(options.hang)return;send({method:'item/agentMessage/delta',params:{threadId:'thread-1',itemId:'a',delta:'回复'}});send({method:'item/completed',params:{threadId:'thread-1',item:{id:'a',type:'agentMessage',text:'回复'}}});send({method:'thread/tokenUsage/updated',params:{threadId:'thread-1',tokenUsage:{total:{inputTokens:5,outputTokens:2}}}});send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:options.failure?'failed':'completed'}}});return result({turn:{id:'turn-1'}})}
if(f.method==='session/new'){if(options.authError)return send({id:f.id,error:{code:-32000,message:'secret accessToken=should-not-leak'}});return result({sessionId:'session-1',models:{availableModels:[{modelId:'native-model',name:'Native model'}]},modes:{availableModes:[{id:'plan'},{id:'accept-edits'}]}})}
if(f.method==='session/set_mode'||f.method==='session/set_model')return result({});
if(f.method==='session/prompt'){if(options.hang)return;send({method:'session/update',params:{sessionId:'other-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'wrong'}}}});send({method:'session/update',params:{sessionId:'session-1',update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'private thought'}}}});send({method:'session/update',params:{sessionId:'session-1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ACP 回复'}}}});return result({stopReason:options.failure?'cancelled':'end_turn'})}
if(f.method==='bad-json')return process.stdout.write('not-json\\n');
if(f.method==='exit')return process.exit(2);
if(f.method==='hang')return;
result({});});
`
  await writeFile(file,script);await chmod(file,0o755)
  let executable=file
  if(process.platform==='win32'){executable=join(root,'server.cmd');await writeFile(executable,`@"${process.execPath}" "${file}" %*\r\n`)}
  const events:any[]=[],request:ExecuteRequest={runId:'run',workspace:root,role:'planner',model:'native-model',effort:'high',prompt:'Test prompt',emit:event=>events.push(event)}
  return{root,log,executable,events,request,frames:async()=> (await readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))}
}

describe('native protocol execution and discovery',()=>{
  it('does not mistake a negative login status or a failed status command for authentication',()=>{
    expect(codexAuthenticationStatus('Not logged in')).toBe(false)
    expect(codexAuthenticationStatus('Logged in using ChatGPT')).toBe(true)
    expect(codexAuthenticationStatus('Logged in',false)).toBeUndefined()
    expect(codexAuthenticationStatus('Timed out',false)).toBeUndefined()
  })
  it('keeps native authentication, model, quota and transport failures actionable without provider payloads',()=>{
    for(const [info,expected] of[['unauthorized','authentication required'],['modelNotFound','model not found'],['usageLimitExceeded','quota'],['sandboxError','权限不足'],[{httpConnectionFailed:{httpStatusCode:503}},'network / API unavailable']] as const){
      const message=codexTurnFailure({status:'failed',error:{codexErrorInfo:info,message:'Authorization: Bearer private-token'}}).message
      expect(message).toContain(expected);expect(message).not.toContain('private-token')
    }
  })
  it('uses Codex app-server with a role sandbox, handles completion before start response and keeps usage',async()=>{
    const f=await fixture(),runner=new NativeProtocolRunner()
    expect(await runner.execute(f.executable,'app-server',f.request)).toEqual({output:'回复',exitCode:0,usage:{inputTokens:5,outputTokens:2}})
    const frames=await f.frames()
    expect(frames.find(frame=>frame.method==='thread/start').params).toMatchObject({cwd:f.root,sandbox:'read-only',approvalPolicy:'never',ephemeral:true})
    expect(frames.find(frame=>frame.method==='turn/start').params).toMatchObject({effort:'high',input:[{type:'text',text:'Test prompt'}]})
    expect(f.events.some(event=>event.kind==='stdout'&&event.message.includes('agent_message'))).toBe(true)
  })
  it('sets ACP mode and selected model before prompting and publishes only the current public answer',async()=>{
    const f=await fixture(),runner=new NativeProtocolRunner()
    expect(await runner.execute(f.executable,'acp',{...f.request,effort:'default',role:'implementer'})).toEqual({output:'ACP 回复',exitCode:0})
    const frames=await f.frames()
    expect(frames.find(frame=>frame.method==='session/set_mode').params.modeId).toBe('accept-edits')
    expect(frames.find(frame=>frame.method==='session/set_model').params.modelId).toBe('native-model')
    expect(JSON.stringify(f.events)).not.toMatch(/private thought|wrong/)
  })
  it.each(['app-server','acp'] as const)('does not report %s interrupted/failed turns as success',async transport=>{
    const f=await fixture({failure:true})
    await expect(new NativeProtocolRunner().execute(f.executable,transport,{...f.request,effort:transport==='acp'?'default':'high'})).rejects.toThrow()
  })
  it.each(['app-server','acp'] as const)('cancels %s by run without leaving an unanswered request',async transport=>{
    const f=await fixture({hang:true}),runner=new NativeProtocolRunner()
    const operation=runner.execute(f.executable,transport,f.request)
    const assertion=expect(operation).rejects.toThrow('已取消')
    for(let i=0;i<100;i++){const frames=await f.frames().catch(()=>[]);if(frames.some(frame=>frame.method==='turn/start'||frame.method==='session/prompt'))break;await new Promise(resolve=>setTimeout(resolve,10))}
    runner.cancel('run');await assertion
  })
  it('discovers account type and models without sending a prompt or exposing account identity/secrets',async()=>{
    const f=await fixture()
    const result=await discoverNativeConnection({kind:'codex',installed:true,executable:f.executable,version:'test',authenticationMessage:''},f.root)
    expect(result).toMatchObject({authenticated:true,connection:{transport:'app-server',state:'connected',accountLabel:'ChatGPT 账号',models:[{id:'native-model',efforts:['high']}]}})
    expect(JSON.stringify(result)).not.toMatch(/private@example|never-forward/)
    expect((await f.frames()).some(frame=>/prompt|turn\/start/.test(frame.method))).toBe(false)
  })
  it('keeps installed, authentication and protocol errors distinct with sanitized feedback',async()=>{
    const f=await fixture({authError:true})
    const result=await discoverNativeConnection({kind:'antigravity',installed:true,executable:f.executable,version:'test',authenticationMessage:''},f.root)
    expect(result).toMatchObject({installed:true,authenticated:false,connection:{state:'login_required'}})
    expect(JSON.stringify(result)).not.toContain('should-not-leak')
  })
  it('fails pending requests on invalid frames, early exit and request timeout',async()=>{
    const f=await fixture()
    for(const method of['bad-json','exit','hang']){const rpc=new StdioRpc(f.executable,[],f.root);try{await expect(rpc.request(method,{},200)).rejects.toThrow()}finally{await rpc.close()}}
  })
  it('rejects unknown model IDs before an ACP prompt can be sent',async()=>{
    const f=await fixture()
    await expect(new NativeProtocolRunner().execute(f.executable,'acp',{...f.request,model:'missing'})).rejects.toThrow('model not found')
    expect((await f.frames()).some(frame=>frame.method==='session/prompt')).toBe(false)
  })
  it('only approves one scoped edit; denies shell permissions, readonly edits, escapes and symlinks',async()=>{
    const f=await fixture(),other=await fixture(),request={...f.request,role:'implementer' as const},params={toolCall:{kind:'edit',locations:[{path:join(f.root,'new.txt')}]},options:[{kind:'allow_once',optionId:'once'}]}
    expect(await acpPermission(request,params)).toMatchObject({outcome:{outcome:'selected',optionId:'once'}})
    expect(await acpPermission(f.request,params)).toMatchObject({outcome:{outcome:'cancelled'}})
    expect(await acpPermission(request,{...params,toolCall:{...params.toolCall,kind:'execute'}})).toMatchObject({outcome:{outcome:'cancelled'}})
    expect(await acpPermission(request,{...params,toolCall:{kind:'edit',locations:[{path:join(other.root,'file')}]}})).toMatchObject({outcome:{outcome:'cancelled'}})
    await symlink(other.root,join(f.root,'escape'),process.platform==='win32'?'junction':'dir')
    expect(await acpPermission(request,{...params,toolCall:{kind:'edit',locations:[{path:join(f.root,'escape','file')}]}})).toMatchObject({outcome:{outcome:'cancelled'}})
  })
  it('limits catalogs to supported choices while retaining assigned models and custom API secrets',()=>{
    expect(codexCatalog([{id:'m',supportedReasoningEfforts:[{reasoningEffort:'ultra'}]}])).toEqual([])
    expect(acpCatalog({models:{availableModels:[{modelId:'a',name:'A'}]}})[0]).toMatchObject({id:'a',efforts:['default']})
    const settings=defaultSettings('/repo'),incoming=Array.from({length:40},(_,i)=>({id:`model-${i}`,label:`Model ${i}`,efforts:['high' as const],source:'discovered' as const}))
    const next=mergeNativeCatalog(settings,[{kind:'codex',installed:true,executable:'codex',version:'test',authenticationMessage:'',connection:{transport:'app-server',state:'connected',models:incoming,authMethods:[],checkedAt:'',message:''}}])
    expect(next.models.codex.length).toBeLessThanOrEqual(40)
    expect(next.models.codex.some(model=>model.id===settings.roles.planner.model)).toBe(true)
    expect(next.roles).toBe(settings.roles);expect(next.models.custom).toBe(settings.models.custom)
  })
})
