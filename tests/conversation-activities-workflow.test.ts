import { rmSync } from './helpers/database'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect,it,vi } from 'vitest'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ConversationActivitiesService } from '../src/main/conversations/activities'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { Orchestrator } from '../src/main/orchestrator'
import { GoalRuntime } from '../src/main/goals/goal-runtime'
import { GitHubFollowupRuntime } from '../src/main/github-followup'
import { DeliveryService } from '../src/main/delivery'
import { approved,recoveryFixture,report,step,waitFor } from './helpers/recovery'

async function fixture(){
  const f=await recoveryFixture([step('a')]);f.db.deleteRun(f.id)
  f.settings.approvals.planner={autoApprove:true,minConfidence:0};f.settings.approvals.reviewer={autoApprove:true,minConfidence:0};f.db.saveSettings(f.settings)
  const registry=new ExecutorRegistry([{kind:'codex',probe:async()=>({installed:true,executable:'fixture',version:'test'}),cancel(){},execute:async request=>{
    if(request.runId.startsWith('conversation:'))return {exitCode:0,output:JSON.stringify({message:'请确认目标',action:{type:'propose_goal',input:{title:'目标',objective:'创建 a.txt，内容严格等于 a，无换行',successCriteria:['文件内容通过独立检查'],constraints:['只改 a.txt'],priority:50,maxIterations:4,maxTaskAttempts:2}}}),usage:{inputTokens:1,outputTokens:1,costUsd:.01}}
    if(request.role==='implementer')writeFileSync(join(request.workspace,'a.txt'),'a')
    return {exitCode:0,output:JSON.stringify(request.role==='planner'?{version:1,summary:'创建文件',assumptions:[],risks:[],steps:[{...step('a'),status:'pending'}]}:request.role==='reviewer'?approved:report('a')),usage:{inputTokens:1,outputTokens:1,costUsd:.01}}
  }}])
  const orchestrator=new Orchestrator(f.db,registry,f.manager,()=>{}),delivery=new DeliveryService(f.db,f.manager,()=>{}),goals=new GoalRuntime(f.db,orchestrator,delivery)
  const source={inspect:async()=>{throw Error('此测试不读取远端')},inspectGitHubDelivery:async()=>{throw Error('此测试不读取远端')},readGitHubRepairFeedback:async()=>{throw Error('此测试不读取远端')}}
  const followup=new GitHubFollowupRuntime(f.db,source,orchestrator),hub=new ConversationActivitiesService(f.db,goals,followup,source,delivery),runtime=new ConversationRuntime(f.db,registry,orchestrator)
  runtime.connectActivities(hub)
  const id=runtime.create(f.root).conversation.id
  runtime.send({conversationId:id,requestId:randomUUID(),text:'提出一个长期目标',mode:'auto'})
  await waitFor(()=>runtime.get(id).turns[0]?.status==='completed')
  await hub.command(id,{type:'approve_goal',turnId:runtime.get(id).turns[0].id})
  await waitFor(()=>runtime.get(id).runs[0]?.status==='completed')
  const runId=runtime.get(id).runs[0].id,goalId=hub.get(id).goals[0].goal.id
  await goals.tick(goalId)
  return {...f,orchestrator,delivery,goals,hub,runtime,conversationId:id,runId,goalId,cleanup(){hub.stop();runtime.shutdown();orchestrator.shutdown();rmSync(f.root,{recursive:true,force:true})}}
}
it('目标验收通过后不自动合并，经对话逐步确认交付后才完成目标',async()=>{
  const f=await fixture()
  try{
    expect(f.goals.get(f.goalId)?.goal.status).toBe('waiting_approval');expect(f.git('status','--porcelain')).toBe('')
    expect(f.db.getRunSummary(f.runId)?.resolution??'open').toBe('open')
    let preview=await f.hub.previewDelivery(f.conversationId,f.runId)
    expect(['commit_task','merge_branch']).toContain(preview.guide.steps.find(step=>step.status==='ready')?.key)
    let iterations=0
    while(preview){
      if(++iterations>6)throw Error('交付未收敛')
      const ready=preview.guide.steps.find(step=>step.status==='ready')!
      const next=await f.hub.executeDelivery(f.conversationId,preview.id,ready.key,preview.confirmationPhrase)
      if(!next)break;preview=next
    }
    expect(readFileSync(join(f.root,'a.txt'),'utf8')).toBe('a');expect(f.db.getRunSummary(f.runId)?.resolution).toBe('merged')
    expect(f.goals.get(f.goalId)?.goal.status).toBe('completed');expect(f.runtime.get(f.conversationId).usage?.modelCalls).toBe(4)
  }finally{f.cleanup()}
},20000)
it('交付预览绑定内容、步骤、归属和一次性确认，源项目同数量改动变化后也失效',async()=>{
  const f=await fixture()
  try{
    writeFileSync(join(f.root,'notes.txt'),'第一版')
    const preview=await f.hub.previewDelivery(f.conversationId,f.runId),other=f.runtime.create(f.root).conversation.id
    await expect(f.hub.executeDelivery(other,preview.id,'protect_source','')).rejects.toThrow('预览已失效')
    writeFileSync(join(f.root,'notes.txt'),'第二版')
    await expect(f.hub.executeDelivery(f.conversationId,preview.id,'protect_source','')).rejects.toThrow('源项目已变化')
    expect(readFileSync(join(f.root,'notes.txt'),'utf8')).toBe('第二版')
    await expect(f.hub.executeDelivery(f.conversationId,preview.id,'protect_source','')).rejects.toThrow('预览已失效')
    const fresh=await f.hub.previewDelivery(f.conversationId,f.runId)
    await expect(f.hub.executeDelivery(f.conversationId,fresh.id,'merge_branch','合并任务分支')).rejects.toThrow('步骤或预览已失效')
  }finally{f.cleanup()}
},20000)
it('合并与清理需要对应确认，错误确认不改变源项目',async()=>{
  const f=await fixture()
  try{
    let preview=await f.hub.previewDelivery(f.conversationId,f.runId)
    if(preview.guide.steps.find(step=>step.status==='ready')?.key==='commit_task')preview=(await f.hub.executeDelivery(f.conversationId,preview.id,'commit_task',''))!
    const head=f.git('rev-parse','HEAD')
    expect(preview.confirmationPhrase).toBe('合并任务分支')
    await expect(f.hub.executeDelivery(f.conversationId,preview.id,'merge_branch','继续')).rejects.toThrow('确认文字')
    expect(f.git('rev-parse','HEAD')).toBe(head)
    preview=await f.hub.previewDelivery(f.conversationId,f.runId)
    preview=(await f.hub.executeDelivery(f.conversationId,preview.id,'merge_branch',preview.confirmationPhrase))!
    expect(preview.guide.steps.find(step=>step.status==='ready')?.key).toBe('cleanup')
    expect(preview.confirmationPhrase).toBe('完成交付并清理')
    await expect(f.hub.executeDelivery(f.conversationId,preview.id,'cleanup','')).rejects.toThrow('确认文字')
    expect(f.db.getRunSummary(f.runId)?.resolution??'open').toBe('open')
  }finally{f.cleanup()}
},20000)
it('读取向导时源文件发生变化，不能把旧预览绑定到新内容',async()=>{
  const f=await fixture()
  try{
    const guide=f.delivery.guide.bind(f.delivery)
    vi.spyOn(f.delivery,'guide').mockImplementationOnce(async runId=>{const result=await guide(runId);writeFileSync(join(f.root,'notes.txt'),'读取期间更新');return result})
    await expect(f.hub.previewDelivery(f.conversationId,f.runId)).rejects.toThrow('读取交付预览期间')
    expect(f.db.getRunSummary(f.runId)?.resolution??'open').toBe('open')
    expect(readFileSync(join(f.root,'notes.txt'),'utf8')).toBe('读取期间更新')
  }finally{f.cleanup()}
},20000)
