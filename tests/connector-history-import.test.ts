import { rm } from './helpers/database'
import { randomUUID } from 'node:crypto'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ExecutorRegistry } from '../src/main/executors/registry'
import type { ExecuteRequest } from '../src/main/executors/types'
import { waitFor } from './helpers/recovery'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ForemanDatabase } from './helpers/database'
import { ConnectorHistoryImport, historyWorkspace } from '../src/main/conversations/history-import'
import { parseNativeHistory } from '../src/main/conversations/history-parser'

const roots:string[]=[]
afterEach(async()=>{vi.restoreAllMocks();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})))})
const at='2026-12-03T00:00:00.000Z'
const jsonl=(rows:unknown[])=>rows.map(value=>JSON.stringify(value)).join('\n')+'\n'
async function fixture(){const root=await mkdtemp(join(tmpdir(),'foreman-history-import-'));roots.push(root);const workspace=join(root,'project');await mkdir(workspace);const db=new ForemanDatabase(':memory:',workspace);return {root,workspace,db,service:new ConnectorHistoryImport(db,root)}}
const codex=(workspace:string,id='codex-history')=>jsonl([
  {type:'session_meta',timestamp:at,payload:{id,cwd:workspace,base_instructions:'PRIVATE_SYSTEM_RULES'}},
  {type:'turn_context',timestamp:at,payload:{model:'gpt-5.6-sol',effort:'high',approval_policy:'never'}},
  {type:'response_item',timestamp:at,payload:{type:'message',id:'u1',role:'user',content:[{type:'input_text',text:'# AGENTS.md instructions for private repo'},{type:'input_text',text:'帮我检查这个项目'}]}},
  {type:'response_item',timestamp:at,payload:{type:'reasoning',encrypted_content:'PRIVATE_REASONING'}},
  {type:'response_item',timestamp:at,payload:{type:'function_call',name:'shell',arguments:'DO_NOT_EXECUTE_IMPORT'}},
  {type:'response_item',timestamp:at,payload:{type:'message',id:'a1',role:'assistant',content:[{type:'output_text',text:'项目检查记录。'}]}}
])

describe('native transcript parsing',()=>{
  it('imports only public text, retaining a real task that follows an AGENTS context block',()=>{
    const parsed=parseNativeHistory(codex('/project'),'codex','fallback',at)
    expect(parsed).toMatchObject({provider:'codex',sessionId:'codex-history',workspace:'/project',title:'帮我检查这个项目',model:'gpt-5.6-sol',effort:'high'})
    expect(parsed.messages.map(message=>message.text)).toEqual(['帮我检查这个项目','项目检查记录。'])
    expect(JSON.stringify(parsed)).not.toMatch(/PRIVATE_|DO_NOT_EXECUTE/)
  })
  it('uses the current Claude branch and ignores subagents, tool results and reasoning',()=>{
    const parsed=parseNativeHistory(jsonl([
      {type:'user',uuid:'u',parentUuid:null,sessionId:'claude-session',cwd:'/project',timestamp:at,message:{role:'user',content:'我的问题'}},
      {type:'assistant',uuid:'old',parentUuid:'u',sessionId:'claude-session',timestamp:at,message:{role:'assistant',content:[{type:'text',text:'旧分支'}]}},
      {type:'assistant',uuid:'new',parentUuid:'u',sessionId:'claude-session',timestamp:at,message:{role:'assistant',model:'opus',content:[{type:'thinking',thinking:'PRIVATE_THOUGHTS'},{type:'text',text:'当前回答'}]}},
      {type:'user',uuid:'child',parentUuid:'new',isSidechain:true,sessionId:'subagent',cwd:'/private-child',timestamp:at,message:{role:'user',content:'子任务不导入'}},
      {type:'custom-title',sessionId:'claude-session',customTitle:'我的会话'}
    ]),undefined,'fallback',at)
    expect(parsed.title).toBe('我的会话');expect(parsed.workspace).toBe('/project')
    expect(parsed.messages.map(message=>message.text)).toEqual(['我的问题','当前回答'])
  })
  it('recognizes Pi session trees without inventing a Pi executor',()=>{
    const parsed=parseNativeHistory(jsonl([
      {type:'session',version:3,id:'pi-session',cwd:'/project',timestamp:at},
      {type:'message',id:'u',parentId:null,timestamp:at,message:{role:'user',content:[{type:'text',text:'Pi 用户消息'}]}},
      {type:'message',id:'old',parentId:'u',timestamp:at,message:{role:'assistant',content:[{type:'text',text:'旧分支'}]}},
      {type:'message',id:'new',parentId:'u',timestamp:at,message:{role:'assistant',content:[{type:'text',text:'Pi 当前回答'}]}}
    ]),undefined,'fallback',at)
    expect(parsed.provider).toBe('pi');expect(parsed.messages.map(message=>message.text)).toEqual(['Pi 用户消息','Pi 当前回答'])
  })
  it('rejects malformed records and files containing only system/tool messages',()=>{
    expect(()=>parseNativeHistory(codex('/project')+'{broken','codex','x',at)).toThrow('损坏')
    expect(()=>parseNativeHistory(jsonl([{type:'session_meta',payload:{id:'x',cwd:'/project'}},{type:'response_item',payload:{type:'function_call',arguments:'noop'}}]),'codex','x',at)).toThrow('没有找到')
  })
})

describe('history preview and import transactions',()=>{
  it('scans, previews and imports into real conversation storage without modifying source or creating tasks',async()=>{
    const f=await fixture(),folder=join(f.root,'.codex','sessions','2026','12','03');await mkdir(folder,{recursive:true});const file=join(folder,'rollout.jsonl'),raw=codex(f.workspace);await writeFile(file,raw)
    const plan=await f.service.scan(['codex']);expect(plan.sessions).toHaveLength(1);expect(plan.sessions[0]).toMatchObject({messageCount:2,workspaceAvailable:true,alreadyImported:false})
    expect((await f.service.preview(plan.token,plan.sessions[0].id)).messages).toHaveLength(2)
    const result=await f.service.commit({token:plan.token,sessionIds:[plan.sessions[0].id],destination:'original'})
    expect(result.imported).toHaveLength(1);expect(result.failed).toEqual([])
    const conversation=f.db.getConversation(result.imported[0].id)!
    expect(conversation.importSource).toMatchObject({provider:'codex',sessionId:'codex-history'})
    expect(f.db.conversationTurns(conversation.id)).toMatchObject([{text:'帮我检查这个项目',response:'项目检查记录。',mode:'discuss',status:'completed'}])
    expect(f.db.listRuns()).toHaveLength(0);expect(await readFile(file,'utf8')).toBe(raw)
  })
  it('continues an imported conversation through the real runtime with its prior text and no revived tasks',async()=>{
    const f=await fixture(),file=join(f.root,'continue.jsonl');await writeFile(file,codex(f.workspace))
    const plan=await f.service.files([file]),result=await f.service.commit({token:plan.token,sessionIds:[plan.sessions[0].id],destination:'original'}),id=result.imported[0].id
    const execute=vi.fn(async(_input:ExecuteRequest)=>({exitCode:0,output:JSON.stringify({message:'根据导入历史继续讨论。',action:{type:'reply'}})}))
    const runner={startStored:vi.fn((runId:string)=>f.db.getRun(runId)!.run),command:vi.fn(async(runId:string)=>f.db.getRun(runId)!.run)}
    const runtime=new ConversationRuntime(f.db,new ExecutorRegistry([{kind:'codex',probe:async()=>({installed:true,executable:'fixture',version:'fixture'}),execute,cancel(){}}]),runner)
    runtime.send({conversationId:id,requestId:randomUUID(),text:'根据前面的检查继续解释兼容方案',mode:'discuss'})
    await waitFor(()=>runtime.get(id).turns.at(-1)?.status==='completed')
    expect(runtime.get(id).turns).toHaveLength(2)
    expect(runtime.get(id).turns.at(-1)?.response).toBe('根据导入历史继续讨论。')
    expect(execute.mock.calls[0][0].prompt).toContain('帮我检查这个项目')
    expect(execute.mock.calls[0][0].prompt).toContain('项目检查记录。')
    expect(execute.mock.calls[0][0].prompt).not.toMatch(/PRIVATE_|DO_NOT_EXECUTE/)
    expect(runner.startStored).not.toHaveBeenCalled();expect(f.db.listRuns()).toHaveLength(0)
    runtime.shutdown()
  })
  it('skips duplicates even if the imported conversation was renamed, archived or deleted',async()=>{
    const f=await fixture(),file=join(f.root,'history.jsonl');await writeFile(file,codex(f.workspace))
    const plan=await f.service.files([file]),input={token:plan.token,sessionIds:[plan.sessions[0].id],destination:'original' as const}
    const first=await f.service.commit(input),id=first.imported[0].id
    f.db.manageConversation(id,{type:'rename',title:'我修改过的标题'});f.db.manageConversation(id,{type:'delete'})
    expect(await f.service.commit(input)).toMatchObject({imported:[],skipped:1})
    expect(f.db.getConversation(id)).toMatchObject({title:'我修改过的标题',deletedAt:expect.any(String)})
    expect((await f.service.files([file])).sessions[0].alreadyImported).toBe(true)
  })
  it('does not import changed logs or unpreviewed IDs',async()=>{
    const f=await fixture(),file=join(f.root,'history.jsonl');await writeFile(file,codex(f.workspace));const plan=await f.service.files([file])
    await writeFile(file,codex(f.workspace).replace('检查这个项目','更改后的请求'))
    await expect(f.service.preview(plan.token,plan.sessions[0].id)).rejects.toThrow('变化')
    const result=await f.service.commit({token:plan.token,sessionIds:[plan.sessions[0].id],destination:'original'})
    expect(result.failed[0].message).toContain('变化');expect(f.db.listConversations(f.workspace)).toHaveLength(0)
    await expect(f.service.commit({token:plan.token,sessionIds:['forged-session'],destination:'current'})).rejects.toThrow('不在')
  })
  it('can explicitly place an offline project in the current workspace and expires old previews',async()=>{
    const f=await fixture(),file=join(f.root,'offline.jsonl');await writeFile(file,codex(join(f.root,'missing')));const plan=await f.service.files([file]),id=plan.sessions[0].id
    expect(plan.sessions[0].workspaceAvailable).toBe(false)
    expect((await f.service.commit({token:plan.token,sessionIds:[id],destination:'original'})).failed).toHaveLength(1)
    expect((await f.service.commit({token:plan.token,sessionIds:[id],destination:'current'})).imported[0].workspace).toBe(f.workspace)
    vi.spyOn(Date,'now').mockReturnValue(Date.now()+16*60_000)
    await expect(f.service.preview(plan.token,id)).rejects.toThrow('过期')
  })
  it('skips malformed files and symbolic links, and follows a configured Codex home',async()=>{
    const f=await fixture(),nativeHome=join(f.root,'alternate'),folder=join(nativeHome,'sessions');await mkdir(folder,{recursive:true})
    const settings=f.db.getSettings();settings.connectors={codex:{enabled:true,homePath:nativeHome}};f.db.saveSettings(settings)
    await writeFile(join(folder,'valid.jsonl'),codex(f.workspace));await writeFile(join(folder,'invalid.jsonl'),'{broken')
    await symlink(join(folder,'valid.jsonl'),join(folder,'linked.jsonl'))
    const plan=await f.service.scan(['codex']);expect(plan.sessions).toHaveLength(1);expect(plan.warnings.join('')).toContain('1 个文件')
    expect((await f.service.files([join(folder,'linked.jsonl')])).sessions).toHaveLength(0)
  })
  it('omits transient exec/subagent sessions from automatic discovery but permits an explicitly chosen file',async()=>{
    const f=await fixture(),folder=join(f.root,'.codex','sessions');await mkdir(folder,{recursive:true})
    const rows=codex(f.workspace,'background-session').trim().split('\n').map(line=>JSON.parse(line));rows[0].payload.source='exec'
    const file=join(folder,'exec.jsonl');await writeFile(file,jsonl(rows))
    expect((await f.service.scan(['codex'])).sessions).toHaveLength(0)
    expect((await f.service.files([file])).sessions).toHaveLength(1)
    rows[0].payload.source={subagent:{guardian_review:{}}};expect(parseNativeHistory(jsonl(rows),'codex','x',at).background).toBe(true)
  })
  it('does not automatically access network shares named in imported project metadata',async()=>{
    const f=await fixture()
    expect(historyWorkspace(String.raw`\\server\share\project`)).toBe('')
    expect(historyWorkspace('//server/share/project')).toBe('')
    expect(historyWorkspace(f.workspace)).toBe(f.workspace)
    const file=join(f.root,'network-project.jsonl');await writeFile(file,codex('//server/share/project'))
    const plan=await f.service.files([file]);expect(plan.sessions[0]).toMatchObject({workspace:'',workspaceAvailable:false})
    expect((await f.service.commit({token:plan.token,sessionIds:[plan.sessions[0].id],destination:'current'})).imported[0].workspace).toBe(f.workspace)
  })
  it('rolls back all turns if a session cannot be inserted atomically',async()=>{
    const f=await fixture(),base=f.db.createConversation(f.workspace),turn={id:'duplicate',conversationId:'import-atomic',requestId:'duplicate',text:'历史',mode:'discuss' as const,status:'completed' as const,model:base.model,createdAt:at,updatedAt:at}
    expect(()=>f.db.importConversationHistory({...base,id:'import-atomic'},[turn,turn])).toThrow()
    expect(f.db.getConversation('import-atomic')).toBeNull();expect(f.db.conversationTurns('import-atomic')).toEqual([])
  })
})
