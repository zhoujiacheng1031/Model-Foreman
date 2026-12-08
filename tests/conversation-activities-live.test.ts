import { rmSync } from './helpers/database'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect,it } from 'vitest'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ConversationActivitiesService } from '../src/main/conversations/activities'
import { CodexExecutor } from '../src/main/executors/codex'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { Orchestrator } from '../src/main/orchestrator'
import { GoalRuntime } from '../src/main/goals/goal-runtime'
import { GitHubFollowupRuntime } from '../src/main/github-followup'
import { DeliveryService } from '../src/main/delivery'
import { recoveryFixture,step,waitFor } from './helpers/recovery'

it.skipIf(process.env.FOREMAN_CONVERSATION_ACTIVITIES_LIVE!=='1')('真实主助手提出目标，经确认执行，保留交付批准点并在对话中完成交付',async()=>{
  const f=await recoveryFixture([step('a')]);f.db.deleteRun(f.id)
  const model=process.env.FOREMAN_CONVERSATION_MODEL||'gpt-6.1-sol'
  for(const role of ['planner','implementer','reviewer'] as const)Object.assign(f.settings.roles[role],{executor:'codex',model,effort:'low'})
  f.settings.approvals={planner:{autoApprove:true,minConfidence:0},reviewer:{autoApprove:true,minConfidence:0}}
  f.settings.execution={maxParallelAgents:1,agents:[]};f.db.saveSettings(f.settings)
  const registry=new ExecutorRegistry([new CodexExecutor()]),orchestrator=new Orchestrator(f.db,registry,f.manager,()=>{}),delivery=new DeliveryService(f.db,f.manager,()=>{}),goals=new GoalRuntime(f.db,orchestrator,delivery)
  const source={inspect:async()=>{throw Error('真实目标验收不读取 GitHub')},inspectGitHubDelivery:async()=>{throw Error('真实目标验收不读取 GitHub')},readGitHubRepairFeedback:async()=>{throw Error('真实目标验收不读取 GitHub')}}
  const followup=new GitHubFollowupRuntime(f.db,source,orchestrator),hub=new ConversationActivitiesService(f.db,goals,followup,source,delivery),runtime=new ConversationRuntime(f.db,registry,orchestrator)
  runtime.connectActivities(hub)
  try{
    const id=runtime.create(f.root).conversation.id
    runtime.send({conversationId:id,requestId:randomUUID(),text:'请使用 propose_goal 提出长期目标，目标为创建 a.txt，UTF-8 内容严格等于 a，无换行、空白或 BOM；只包含一个 successCriteria“a.txt 内容严格等于单个字母 a”。constraints 保持其他文件不变、不创建额外测试文件、不推送、不创建 PR。priority 为50，maxIterations为4，maxTaskAttempts为2。采用已配置的独立验证命令。现在只展示提案，等我点击确认再启动。',mode:'auto'})
    await waitFor(()=>['completed','failed'].includes(runtime.get(id).turns.at(-1)?.status??''),120000)
    let detail=runtime.get(id),turn=detail.turns.at(-1)!
    expect(turn.goalProposal,turn.error??turn.response).toBeDefined();expect(f.db.listGoals()).toHaveLength(0);expect(detail.runs).toHaveLength(0)
    await hub.command(id,{type:'approve_goal',turnId:turn.id})
    await waitFor(()=>runtime.get(id).runs.some(run=>['completed','failed','paused','awaiting_approval','awaiting_review_approval'].includes(run.status)),240000)
    detail=runtime.get(id);const run=detail.runs[0]
    expect(run.status,JSON.stringify({error:run.error,report:run.implementationReport,review:run.reviewDecision})).toBe('completed')
    expect(readFileSync(join(run.executionWorkspace!,'a.txt'),'utf8')).toBe('a')
    const goalId=hub.get(id).goals[0].goal.id;await goals.tick(goalId)
    expect(goals.get(goalId)?.goal.status).toBe('waiting_approval');expect(f.git('status','--porcelain')).toBe('')
    runtime.send({conversationId:id,requestId:randomUUID(),text:`请使用 show_delivery 打开任务 ${run.id} 的交付向导，我将逐步检查并确认；你不要直接合并或清理。`,mode:'auto',targetRunId:run.id})
    await waitFor(()=>['completed','failed'].includes(runtime.get(id).turns.at(-1)?.status??''),120000)
    turn=runtime.get(id).turns.at(-1)!;expect(turn.suggestedDeliveryRunId,turn.error??turn.response).toBe(run.id)
    const steps:string[]=[]
    let preview=await hub.previewDelivery(id,run.id)
    for(let i=0;i<6;i++){
      const step=preview.guide.steps.find(step=>step.status==='ready')!;steps.push(step.key)
      const next=await hub.executeDelivery(id,preview.id,step.key,preview.confirmationPhrase)
      if(!next)break;preview=next
    }
    expect(f.db.getRunSummary(run.id)?.resolution).toBe('merged');expect(goals.get(goalId)?.goal.status).toBe('completed');expect(readFileSync(join(f.root,'a.txt'),'utf8')).toBe('a')
    const usage=runtime.get(id).usage!
    const result={status:'passed',verifiedAt:new Date().toISOString(),model,realModel:true,platform:process.platform,proposalBeforeExecution:true,goals:1,runs:1,verification:run.verification?.status,review:run.reviewDecision?.verdict,manualDeliveryBoundary:true,modelSuggestedDelivery:true,explicitDeliverySteps:steps,goalStatus:'completed',runResolution:'merged',modelCalls:usage.modelCalls,tokensReported:usage.tokens,unknownCostCalls:usage.unknownCostCalls,remoteWrites:0}
    if(process.env.FOREMAN_CONVERSATION_REPORT)writeFileSync(process.env.FOREMAN_CONVERSATION_REPORT,JSON.stringify(result,null,2))
  }finally{hub.stop();runtime.shutdown();orchestrator.shutdown();rmSync(f.root,{recursive:true,force:true})}
},540000)
