import { rmSync } from './helpers/database'
import { approvePendingInstructions } from './helpers/conversation-instructions'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { Orchestrator } from '../src/main/orchestrator'
import { DeliveryService } from '../src/main/delivery'
import { ForemanDatabase } from './helpers/database'
import { GitWorktreeManager } from '../src/main/workspace/git-worktree'
import { approved, recoveryFixture, report, step, waitFor } from './helpers/recovery'

it('三个独立任务最多两个并行，真实工作树隔离、分别验证审核，并经确认串行交付', async () => {
  const f = await recoveryFixture([step('a')])
  let active = 0, peak = 0
  let started = 0
  const releases: Array<() => void> = []
  const models: string[] = []
  f.db.deleteRun(f.id)
  const settings = f.db.getSettings()
  settings.execution = { maxParallelAgents:4,agents:[{...settings.roles.implementer,model:'worker-B'}] }
  settings.verification.commands = ['node -e "const fs=require(\'fs\');for(const file of fs.readdirSync(\'.\').filter(x=>x.endsWith(\'.txt\')))if(fs.readFileSync(file,\'utf8\')!==file.slice(0,-4))process.exit(1)"']
  f.db.saveSettings(settings)
  const registry = new ExecutorRegistry([{ kind:'codex',probe:async()=>({installed:true,executable:'fixture',version:'test'}),cancel(){},execute:async request=>{
    if(request.runId.startsWith('conversation:'))return{exitCode:0,usage:{inputTokens:1,outputTokens:1,costUsd:.001},output:JSON.stringify({message:'拆分独立工作',action:{type:'delegate_batch',tasks:['a','b','c'].map((id,index)=>({title:id,objective:`创建 ${id}.txt，内容严格等于 ${id}`,files:[`${id}.txt`],workflow:'quick',workerId:index===1?'agent-1':'default'}))}})}
    const run=f.db.getRunSummary(request.runId)!,id=run.title
    if(request.role==='implementer'){
      expect(request.prompt).toContain(JSON.stringify(settings.verification.commands[0]))
      active++;peak=Math.max(peak,active);models.push(request.model)
      try{started++;if(started<=2)await new Promise<void>(resolve=>{releases.push(resolve);if(releases.length===2)releases.forEach(release=>release())});writeFileSync(join(request.workspace,`${id}.txt`),id)}finally{active--}
    }
    return{exitCode:0,usage:{inputTokens:2,outputTokens:1,costUsd:.002},output:JSON.stringify(request.role==='reviewer'?approved:report(id))}
  }}])
  const orchestrator=new Orchestrator(f.db,registry,f.manager,()=>{})
  const runtime=new ConversationRuntime(f.db,registry,orchestrator)
  try{
    const id=runtime.create(f.root).conversation.id
    runtime.startScheduler()
    runtime.send({conversationId:id,requestId:randomUUID(),text:'并行创建 a、b、c 三个独立文件',mode:'auto'})
    await waitFor(()=>runtime.get(id).turns.at(-1)?.instructionProposal?.state==='pending'||runtime.get(id).turns.at(-1)?.status==='failed')
    await approvePendingInstructions(runtime,id)
    await waitFor(()=>runtime.get(id).runs.length===3&&runtime.get(id).runs.every(run=>run.status==='completed'),20000)
    const detail=runtime.get(id)
    expect(peak).toBe(2)
    expect(models).toContain('worker-B')
    expect(new Set(detail.runs.map(run=>run.executionWorkspace)).size).toBe(3)
    expect(detail.runs.every(run=>run.verification?.status==='passed'&&run.reviewDecision?.verdict==='approved')).toBe(true)
    expect(f.git('status','--porcelain')).toBe('')
    const delivery=new DeliveryService(f.db,f.manager,()=>{})
    for(const [index,run] of detail.runs.entries()){
      if(index>0){
        await expect(delivery.merge(run.id)).rejects.toThrow()
        const latest=runtime.get(id)
        await runtime.command({conversationId:id,runId:run.id,revision:latest.revisions[run.id],command:{type:'refresh_source'}})
        await waitFor(()=>runtime.get(id).runs.find(value=>value.id===run.id)?.status==='completed')
      }
      await delivery.merge(run.id)
    }
    for(const id of ['a','b','c'])expect(readFileSync(join(f.root,`${id}.txt`),'utf8')).toBe(id)
    expect(f.db.conversationUsage(id).modelCalls).toBe(9)
  }finally{releases.forEach(release=>release());runtime.shutdown();orchestrator.shutdown();rmSync(f.root,{recursive:true,force:true})}
},30000)

it('预算在审核前耗尽时保留实现和验证，增额后从原检查点继续，不重复实现',async()=>{
  const f=await recoveryFixture([step('a')]);f.db.deleteRun(f.id)
  let implementations=0
  const registry=new ExecutorRegistry([{kind:'codex',probe:async()=>({installed:true,executable:'fixture',version:'test'}),cancel(){},execute:async request=>{
    const main=request.runId.startsWith('conversation:')
    if(request.role==='implementer'){implementations++;writeFileSync(join(request.workspace,'a.txt'),'a')}
    return{exitCode:0,usage:{inputTokens:1,outputTokens:1,costUsd:.001},output:JSON.stringify(main?{message:'创建文件',action:{type:'delegate_batch',tasks:[{title:'a',objective:'创建 a.txt 内容严格等于 a',files:['a.txt'],workflow:'quick'}]}}:request.role==='reviewer'?approved:report('a'))}
  }}])
  const orchestrator=new Orchestrator(f.db,registry,f.manager,()=>{}),runtime=new ConversationRuntime(f.db,registry,orchestrator)
  try{
    let detail=runtime.create(f.root);const id=detail.conversation.id
    runtime.setPolicy(id,{...detail.conversation.policy!,maxModelCalls:2},detail.conversation.policyVersion!)
    runtime.send({conversationId:id,requestId:randomUUID(),text:'开始创建',mode:'auto'})
    await waitFor(()=>runtime.get(id).turns.at(-1)?.instructionProposal?.state==='pending'||runtime.get(id).turns.at(-1)?.status==='failed')
    await approvePendingInstructions(runtime,id)
    await waitFor(()=>runtime.get(id).runs[0]?.pauseReason==='budget')
    const run=runtime.get(id).runs[0]
    expect(run.status).toBe('paused');expect(run.implementationReport).toBeDefined();expect(implementations).toBe(1)
    await waitFor(()=>!orchestrator.isExecuting(run.id))
    detail=runtime.get(id);runtime.setPolicy(id,{...detail.conversation.policy!,maxModelCalls:4},detail.conversation.policyVersion!)
    detail=runtime.get(id)
    await runtime.command({conversationId:id,runId:run.id,revision:detail.revisions[run.id],command:{type:'resume'}})
    await waitFor(()=>runtime.get(id).runs[0].status==='completed')
    expect(implementations).toBe(1)
    expect(runtime.get(id).usage?.modelCalls).toBe(3)
  }finally{runtime.shutdown();orchestrator.shutdown();rmSync(f.root,{recursive:true,force:true})}
},20000)

it('空项目的并发任务串行建立一次 Git 基线，再创建不同的工作树',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'foreman-empty-batch-')))
  const db=new ForemanDatabase(':memory:',root),manager=new GitWorktreeManager(join(root,'unused'))
  try{
    const runs=['a','b'].map(title=>db.createRun({workspace:root,title,objective:'独立任务'}))
    const prepared=await Promise.all(runs.map(run=>manager.prepare(run)))
    expect(new Set(prepared.map(value=>value.path)).size).toBe(2)
    expect(new Set(prepared.map(value=>value.baseCommit)).size).toBe(1)
    expect(execFileSync('git',['-C',root,'rev-list','--count','HEAD'],{encoding:'utf8'}).trim()).toBe('1')
  }finally{rmSync(root,{recursive:true,force:true})}
},20000)

it('更新交付基线遇到真实冲突时中止合并，源项目和任务文件均保留',async()=>{
  const f=await recoveryFixture([step('a')])
  try{
    const run=f.read()
    writeFileSync(join(run.executionWorkspace!,'a.txt'),'task')
    writeFileSync(join(f.root,'a.txt'),'source');f.git('add','a.txt');f.git('commit','-m','source change')
    const sourceHead=f.git('rev-parse','HEAD')
    await expect(f.manager.refreshSource(run)).rejects.toThrow('发生冲突')
    expect(f.git('rev-parse','HEAD')).toBe(sourceHead)
    expect(readFileSync(join(f.root,'a.txt'),'utf8')).toBe('source')
    expect(readFileSync(join(run.executionWorkspace!,'a.txt'),'utf8')).toBe('task')
    expect(execFileSync('git',['-C',run.executionWorkspace!,'status','--porcelain'],{encoding:'utf8'}).trim()).toBe('')
  }finally{rmSync(f.root,{recursive:true,force:true})}
},20000)

it('实际改动超出声明范围时停止验收，文件留在隔离工作区，不能交付',async()=>{
  const f=await recoveryFixture([step('a')]);f.db.deleteRun(f.id)
  const registry=new ExecutorRegistry([{kind:'codex',probe:async()=>({installed:true,executable:'fixture',version:'test'}),cancel(){},execute:async request=>{
    if(request.runId.startsWith('conversation:'))return{exitCode:0,output:JSON.stringify({message:'委派',action:{type:'delegate_batch',tasks:[{title:'a',objective:'创建 a.txt',files:['a.txt'],workflow:'quick'}]}})}
    writeFileSync(join(request.workspace,'b.txt'),'越界');return{exitCode:0,output:JSON.stringify(report('b'))}
  }}])
  const orchestrator=new Orchestrator(f.db,registry,f.manager,()=>{}),runtime=new ConversationRuntime(f.db,registry,orchestrator)
  try{
    const id=runtime.create(f.root).conversation.id;runtime.send({conversationId:id,requestId:randomUUID(),text:'开始',mode:'auto'})
    await waitFor(()=>runtime.get(id).turns.at(-1)?.instructionProposal?.state==='pending'||runtime.get(id).turns.at(-1)?.status==='failed')
    await approvePendingInstructions(runtime,id)
    await waitFor(()=>runtime.get(id).runs[0]?.status==='failed')
    const run=runtime.get(id).runs[0]
    expect(run.error).toContain('超出声明文件范围');expect(run.verification).toBeUndefined()
    expect(readFileSync(join(run.executionWorkspace!,'b.txt'),'utf8')).toBe('越界')
    await expect(new DeliveryService(f.db,f.manager,()=>{}).merge(run.id)).rejects.toThrow()
    expect(f.git('status','--porcelain')).toBe('')
  }finally{runtime.shutdown();orchestrator.shutdown();rmSync(f.root,{recursive:true,force:true})}
},20000)
