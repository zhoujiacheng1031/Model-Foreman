import { rmSync } from './helpers/database'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ForemanDatabase } from './helpers/database'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ExecutorRegistry } from '../src/main/executors/registry'
import type { ExecuteRequest } from '../src/main/executors/types'
import type { ConversationInstructionCommand, ConversationTurn } from '../src/shared/conversations'
import { waitFor } from './helpers/recovery'
import { ConversationContext } from '../src/main/conversations/context'

const action={type:'delegate',title:'修复搜索',objective:'目标：搜索能找到当前项目。约束：保留现有导航。验收：键盘与鼠标都能选择结果。',workflow:'standard'}
const reply={message:'先讨论',action:{type:'reply'}}
const approve=(turn:ConversationTurn):Extract<ConversationInstructionCommand,{type:'approve'}>=>({type:'approve',turnId:turn.id,version:turn.version!,tasks:turn.instructionProposal!.tasks.map(({title,objective,workflow})=>({title,objective,workflow}))})
function fixture(file=':memory:'){
  const db=new ForemanDatabase(file,'/repo')
  const execute=vi.fn(async(_request:ExecuteRequest)=>({exitCode:0,output:JSON.stringify({message:'请检查整理后的执行指令。',action})}))
  const registry=new ExecutorRegistry([{kind:'codex',probe:async()=>({installed:true,executable:'fixture',version:'test'}),execute,cancel(){}}])
  const runner={startStored:vi.fn((id:string)=>db.getRunSummary(id)!),command:vi.fn(async(id:string)=>db.getRunSummary(id)!)}
  const runtime=new ConversationRuntime(db,registry,runner),id=runtime.create('/repo').conversation.id
  const input=(text='修复项目搜索',mode:'auto'|'discuss'='auto')=>({conversationId:id,requestId:randomUUID(),text,mode})
  const settled=async()=>{await waitFor(()=>runtime.get(id).turns.every(turn=>!['thinking','delegating'].includes(turn.status)));return runtime.get(id)}
  const prepare=async()=>{runtime.send(input());return(await settled()).turns.at(-1)!}
  return{db,execute,registry,runner,runtime,id,input,settled,prepare}
}

describe('clarification and confirmed execution instructions',()=>{
  it('asks critical questions, carries answers in context and remains inert until edited instructions are confirmed',async()=>{
    const f=fixture(),planner=f.db.getSettings().roles.planner
    f.runtime.setModel(f.id,{...planner,model:'gpt-5.6-terra',effort:'xhigh'})
    f.execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'先明确验收范围。',action:{type:'clarify',questions:['搜索范围是当前项目还是全部项目？']}})})
    f.runtime.send(f.input('搜索不太好用'));expect((await f.settled()).turns[0].clarification?.questions).toHaveLength(1)
    expect(f.db.listRuns()).toHaveLength(0)
    f.runtime.send(f.input('只搜索当前项目，保留键盘选择。'));const turn=(await f.settled()).turns[1]
    expect(f.execute.mock.calls[1][0].prompt).toContain('搜索范围是当前项目还是全部项目？')
    expect(turn.instructionProposal).toMatchObject({state:'pending',roles:{planner}})
    expect(f.runner.startStored).not.toHaveBeenCalled();expect(f.db.listRuns()).toHaveLength(0)
    const command=approve(turn);command.tasks[0].objective+=' 验收时还要检查空结果提示。'
    const confirmed=await f.runtime.commandInstructions(f.id,command)
    expect(confirmed.runs[0].objective).toBe(command.tasks[0].objective)
    expect(confirmed.runs[0].executionModels?.planner).toEqual(planner)
    expect(confirmed.conversation.model.model).toBe('gpt-5.6-terra')
    expect(confirmed.turns[1].instructionProposal?.state).toBe('approved')
    await f.runtime.commandInstructions(f.id,command)
    expect(f.runner.startStored).toHaveBeenCalledTimes(1);expect(f.db.listRuns()).toHaveLength(1)
  })
  it('persists an unconfirmed preview across restart without launching it',async()=>{
    const folder=mkdtempSync(join(tmpdir(),'foreman-instructions-'))
    try{const file=join(folder,'state.db'),f=fixture(file),turn=await f.prepare(),db=new ForemanDatabase(file,'/repo'),start=vi.fn((id:string)=>db.getRunSummary(id)!)
      const runtime=new ConversationRuntime(db,f.registry,{...f.runner,startStored:start})
      expect(runtime.get(f.id).turns[0].instructionProposal?.state).toBe('pending');runtime.tick();expect(start).not.toHaveBeenCalled()
      await runtime.commandInstructions(f.id,approve(turn));expect(start).toHaveBeenCalledTimes(1)
    }finally{rmSync(folder,{recursive:true,force:true})}
  })
  it('rejects foreign, stale, malformed and structurally altered confirmations',async()=>{
    const f=fixture(),turn=await f.prepare(),command=approve(turn),other=f.runtime.create('/other').conversation.id
    await expect(f.runtime.commandInstructions(other,command)).rejects.toThrow('不属于')
    await expect(f.runtime.commandInstructions(f.id,{...command,version:command.version-1})).rejects.toThrow('已变化')
    await expect(f.runtime.commandInstructions(f.id,{...command,tasks:[]})).rejects.toThrow()
    await expect(f.runtime.commandInstructions(f.id,{...command,tasks:[{...command.tasks[0],objective:' '}]})).rejects.toThrow()
    const tampered={...command,tasks:[{...command.tasks[0],files:['private']}]}
    await expect(f.runtime.commandInstructions(f.id,tampered)).rejects.toThrow()
    expect(f.db.listRuns()).toHaveLength(0)
  })
  it('supersedes a preview when the user adds a newer message, retaining its text for rewriting',async()=>{
    const f=fixture(),turn=await f.prepare();f.execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify(reply)})
    f.runtime.send(f.input('验收还必须包含空结果提示'));await f.settled()
    expect(f.runtime.get(f.id).turns[0].instructionProposal?.state).toBe('superseded')
    expect(f.execute.mock.calls[1][0].prompt).toContain(action.objective)
    await expect(f.runtime.commandInstructions(f.id,approve(turn))).rejects.toThrow('已变化')
    expect(f.db.listRuns()).toHaveLength(0)
  })
  it('saves edited instructions before returning to clarification, including through history compaction',async()=>{
    const f=fixture(),turn=await f.prepare(),command=approve(turn)
    command.tasks[0].objective='用户修改：禁止更改其他项目，必须验收空结果。'
    await f.runtime.commandInstructions(f.id,{...command,type:'clarify'})
    expect(f.runtime.get(f.id).turns[0].instructionProposal?.state).toBe('clarifying')
    expect(f.db.listRuns()).toHaveLength(0)
    f.execute.mockResolvedValue({exitCode:0,output:JSON.stringify(reply)})
    for(let index=0;index<4;index++){f.runtime.send(f.input(`继续澄清第 ${index+1} 点`));await f.settled()}
    expect(f.execute.mock.calls[1][0].prompt).toContain(command.tasks[0].objective)
    const context=new ConversationContext(f.db,1),summary=context.build(f.id).summary
    expect(summary?.entries[0].instructions).toMatchObject({state:'clarifying',detailsTruncated:true})
    expect(JSON.stringify(context.read(f.id,[turn.id]))).toContain(command.tasks[0].objective)
    await expect(f.runtime.commandInstructions(f.id,command)).rejects.toThrow('已变化')
  })
  it('invalidates an interrupted preview and does not silently start it on recovery',async()=>{
    const f=fixture(),turn=await f.prepare()
    f.db.updateConversationTurn(turn.id,{status:'thinking'},['completed']);f.db.recoverConversationTurns();f.runtime.tick()
    expect(f.runtime.get(f.id).turns[0]).toMatchObject({status:'interrupted',instructionProposal:{state:'superseded'}})
    expect(f.runner.startStored).not.toHaveBeenCalled();expect(f.db.listRuns()).toHaveLength(0)
  })
  it('rejects unavailable batch workers before showing a ready-to-confirm preview',async()=>{
    const f=fixture();f.execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'先预览',action:{type:'delegate_batch',tasks:[{title:'A',objective:'实现 A',workflow:'standard',files:['src/a'],workerId:'agent-4'}]}})})
    const turn=await f.prepare();expect(turn).toMatchObject({status:'failed',error:expect.stringContaining('执行者配置不存在')})
    expect(turn.instructionProposal).toBeUndefined();expect(f.db.listRuns()).toHaveLength(0)
  })
  it('requires a fresh preview if task roles or selected sources change',async()=>{
    const f=fixture(),turn=await f.prepare(),settings=f.db.getSettings();settings.roles.reviewer.model='changed-reviewer';f.db.saveSettings(settings)
    await expect(f.runtime.commandInstructions(f.id,approve(turn))).rejects.toThrow('分工或执行设置已变化')
    const g=fixture(),next=await g.prepare(),conversation=g.runtime.get(g.id).conversation;g.db.saveConversation({...conversation,sourceVersion:1})
    await expect(g.runtime.commandInstructions(g.id,approve(next))).rejects.toThrow('来源已更新')
    expect(f.db.listRuns()).toHaveLength(0);expect(g.db.listRuns()).toHaveLength(0)
  })
  it('revalidates source snapshots and active conversation state after asynchronous verification',async()=>{
    const f=fixture(),conversation=f.runtime.get(f.id).conversation
    f.db.saveConversation({...conversation,sources:[{id:randomUUID(),name:'requirements.txt',path:'/fixture/requirements.txt',kind:'text',bytes:4,sha256:'a'.repeat(64),addedAt:new Date().toISOString()}]})
    const verify=vi.fn(async()=>{});f.runtime.connectSources({verify});const turn=await f.prepare()
    verify.mockRejectedValueOnce(Error('来源文件已变化'))
    await expect(f.runtime.commandInstructions(f.id,approve(turn))).rejects.toThrow('来源文件已变化')
    let release!:()=>void;verify.mockImplementationOnce(()=>new Promise<void>(resolve=>{release=resolve}))
    const pending=f.runtime.commandInstructions(f.id,approve(turn));await waitFor(()=>!!release)
    f.runtime.manage(f.id,{type:'archive',archived:true});release()
    await expect(pending).rejects.toThrow('恢复对话');expect(f.db.listRuns()).toHaveLength(0)
  })
  it('creates at most one task under concurrent and retried confirmation requests',async()=>{
    const f=fixture(),command=approve(await f.prepare())
    await Promise.allSettled([f.runtime.commandInstructions(f.id,command),f.runtime.commandInstructions(f.id,command)])
    await f.runtime.commandInstructions(f.id,command)
    expect(f.db.listRuns()).toHaveLength(1);expect(f.runner.startStored).toHaveBeenCalledTimes(1)
  })
  it('keeps a batch atomic and preserves declared file scopes when the user edits its instructions',async()=>{
    const f=fixture();f.execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'两个独立任务待确认。',action:{type:'delegate_batch',tasks:[{...action,title:'A',files:['src/a']},{...action,title:'B',files:['src/b']}].map(({type,...task})=>task)}})})
    const turn=await f.prepare();expect(f.db.conversationJobs(f.id)).toHaveLength(0)
    const command=approve(turn);command.tasks[0].objective='编辑后的完整目标、约束和验收。'
    const detail=await f.runtime.commandInstructions(f.id,command)
    expect(detail.runs).toHaveLength(2);expect(detail.runs.map(run=>run.fileScope)).toEqual([['src/a'],['src/b']])
    expect(detail.runs[0].objective).toBe(command.tasks[0].objective)
    await f.runtime.commandInstructions(f.id,command);expect(f.db.conversationJobs(f.id)).toHaveLength(2)
  })
  it('allows cancellation and read-only clarification, and rechecks the live budget at confirmation',async()=>{
    const f=fixture(),turn=await f.prepare();await f.runtime.commandInstructions(f.id,{type:'dismiss',turnId:turn.id,version:turn.version!})
    await expect(f.runtime.commandInstructions(f.id,approve(turn))).rejects.toThrow('已变化');expect(f.db.listRuns()).toHaveLength(0)
    const g=fixture(),preview=await g.prepare(),conversation=g.runtime.get(g.id).conversation
    g.runtime.setPolicy(g.id,{...conversation.policy!,maxModelCalls:1},conversation.policyVersion!)
    await expect(g.runtime.commandInstructions(g.id,approve(preview))).rejects.toThrow('调用次数')
    const h=fixture();h.execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'先确认需求。',action:{type:'clarify',questions:['希望改变哪种行为？']}})})
    h.runtime.send(h.input('先聊聊','discuss'));expect((await h.settled()).turns[0].status).toBe('completed');expect(h.db.listRuns()).toHaveLength(0)
  })
})
