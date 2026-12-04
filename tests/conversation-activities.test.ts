import { randomUUID } from 'node:crypto'
import { describe,expect,it,vi } from 'vitest'
import type { GitHubDeliveryStatus, RepositoryInspection } from '../src/shared/contracts'
import { ForemanDatabase } from '../src/main/storage/database'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ConversationActivitiesService, activityRevision } from '../src/main/conversations/activities'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { Orchestrator } from '../src/main/orchestrator'
import { GoalRuntime } from '../src/main/goals/goal-runtime'
import { GitHubFollowupRuntime } from '../src/main/github-followup'
import { DeliveryService } from '../src/main/delivery'
import { approved, report, waitFor } from './helpers/recovery'

const goalInput={title:'目标',objective:'实现可验证结果',successCriteria:['结果通过'],constraints:['保持兼容'],priority:50,maxIterations:4,maxTaskAttempts:2}
function fixture(){
  const db=new ForemanDatabase(':memory:','/repo'),settings=db.getSettings();settings.memory.enabled=false;db.saveSettings(settings)
  const execute=vi.fn(async(request:import('../src/main/executors/types').ExecuteRequest)=>({exitCode:0,output:JSON.stringify(request.runId.startsWith('conversation:')?{message:'已收到',action:{type:'reply'}}:request.role==='planner'?{version:1,summary:'计划',assumptions:[],risks:[],steps:[{id:'a',title:'a',description:'a',acceptanceCriteria:['通过'],files:[],verificationCommands:[],status:'pending'}]}:request.role==='reviewer'?approved:report('a')),usage:{inputTokens:1,outputTokens:1,costUsd:.01}}))
  const registry=new ExecutorRegistry([{kind:'codex',probe:async()=>({installed:true,executable:'fixture',version:'test'}),cancel(){},execute}])
  const workspace={prepare:async()=>({path:'/repo',branch:'foreman/test',baseCommit:'base',isolated:true,sourceDirty:false,initializedRepository:false}),inspect:async()=>({diff:'',stat:'',filesChanged:0,additions:0,deletions:0}),merge:vi.fn(async()=>({commit:'merged'})),discard:async()=>({}),assertDeliveryEvidence:async()=>{}}
  const orchestrator=new Orchestrator(db,registry,workspace,()=>{}),delivery=new DeliveryService(db,workspace,()=>{}),goals=new GoalRuntime(db,orchestrator,delivery,async()=>'stable')
  const repository:RepositoryInspection={connected:true,hasCommits:true,bootstrapEligible:false,workspace:'/repo',root:'/repo',detached:false,branch:'main',head:'a'.repeat(40),fullHead:'a'.repeat(40),ahead:0,behind:0,staged:0,unstaged:0,untracked:0,conflicts:0,clean:true,provider:'github',remoteWebUrl:'https://github.com/example/repo',branches:[],message:'已连接'}
  const github:GitHubDeliveryStatus={available:true,authenticated:true,repository:'example/repo',remoteHead:'a'.repeat(40),workflowRuns:[],polledAt:new Date().toISOString(),message:'无检查'}
  const source={inspect:vi.fn(async()=>repository),inspectGitHubDelivery:vi.fn(async()=>github),readGitHubRepairFeedback:vi.fn(async()=>github)}
  const followup=new GitHubFollowupRuntime(db,source,orchestrator),hub=new ConversationActivitiesService(db,goals,followup,source,delivery)
  const runtime=new ConversationRuntime(db,registry,orchestrator);runtime.connectActivities(hub)
  const id=runtime.create('/repo').conversation.id
  const input=(text='开始',mode:'auto'|'discuss'='auto')=>({conversationId:id,requestId:randomUUID(),text,mode})
  const settled=async()=>{await waitFor(()=>runtime.get(id).turns.every(turn=>!['thinking','delegating'].includes(turn.status)));return runtime.get(id)}
  const proposal=()=>{execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'请确认目标',action:{type:'propose_goal',input:goalInput}}),usage:{inputTokens:1,outputTokens:1,costUsd:.01}});runtime.send(input('创建长期目标'))}
  return {db,registry,execute,orchestrator,workspace,goals,hub,runtime,source,repository,github,followup,id,input,settled,proposal}
}

describe('主对话项目协作',()=>{
  it('目标提案持久化，用户确认前不创建、不启动；重复确认不会重复目标',async()=>{
    const f=fixture();f.proposal();let detail=await f.settled();const turn=detail.turns[0]
    expect(turn.goalProposal?.state).toBe('pending');expect(f.goals.list()).toHaveLength(0);expect(f.db.listRuns()).toHaveLength(0)
    await f.hub.command(f.id,{type:'approve_goal',turnId:turn.id})
    await waitFor(()=>f.db.listRuns()[0]?.status==='awaiting_approval')
    expect(f.goals.list()).toHaveLength(1);expect(f.db.listRuns()).toHaveLength(1)
    detail=f.runtime.get(f.id);expect(detail.turns[0].goalProposal?.state).toBe('approved');expect(detail.linkedRunIds).toHaveLength(1)
    expect(f.db.conversationUsage(f.id).modelCalls).toBe(2)
    await expect(f.hub.command(f.id,{type:'approve_goal',turnId:turn.id})).rejects.toThrow('提案状态')
    expect(f.goals.list()).toHaveLength(1)
  })
  it('仅讨论不能提出目标、控制目标或代替交付确认',async()=>{
    for(const action of [{type:'propose_goal',input:goalInput},{type:'pause_goal',goalId:randomUUID()},{type:'show_delivery',runId:randomUUID()}]){
      const f=fixture();f.execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'尝试',action}),usage:{inputTokens:1,outputTokens:1,costUsd:.01}});f.runtime.send(f.input('只讨论','discuss'))
      expect((await f.settled()).turns[0].status).toBe('failed');expect(f.goals.list()).toHaveLength(0);expect(f.db.listRuns()).toHaveLength(0)
    }
  })
  it('撤回提案后不能批准；其他对话不能批准此提案',async()=>{
    const f=fixture();f.proposal();const turn=(await f.settled()).turns[0],other=f.runtime.create('/repo').conversation.id
    await expect(f.hub.command(other,{type:'approve_goal',turnId:turn.id})).rejects.toThrow('不属于')
    await f.hub.command(f.id,{type:'dismiss_goal',turnId:turn.id});await expect(f.hub.command(f.id,{type:'approve_goal',turnId:turn.id})).rejects.toThrow('状态')
    expect(f.goals.list()).toHaveLength(0)
  })
  it('预算不足时保留提案，不产生半个目标或任务',async()=>{
    const f=fixture();f.proposal();const turn=(await f.settled()).turns[0],detail=f.runtime.get(f.id)
    f.runtime.setPolicy(f.id,{...detail.conversation.policy!,maxModelCalls:1},detail.conversation.policyVersion!)
    await expect(f.hub.command(f.id,{type:'approve_goal',turnId:turn.id})).rejects.toThrow('调用次数')
    expect(f.db.listGoals()).toHaveLength(0);expect(f.db.conversationLinks(f.id)).toHaveLength(0);expect(f.db.getConversationTurn(turn.id)?.goalProposal?.state).toBe('pending')
  })
  it('历史任务只关联一次，保留原 ID、日志及检查点，不重新调用模型',async()=>{
    const f=fixture(),run=f.db.createRun({workspace:'/repo',title:'旧任务',objective:'保持'});f.db.updateRun(run.id,{status:'paused',checkpointPhase:'implementing'})
    f.db.addEvent({runId:run.id,at:new Date().toISOString(),phase:'paused',kind:'status',message:'原日志'})
    await f.hub.command(f.id,{type:'attach_run',runId:run.id});await f.hub.command(f.id,{type:'attach_run',runId:run.id})
    expect(f.runtime.get(f.id).runs.map(run=>run.id)).toEqual([run.id]);expect(f.db.getRun(run.id)?.events[0].message).toBe('原日志');expect(f.execute).not.toHaveBeenCalled()
    expect(f.hub.continueRun(run.id)).toBe(f.id);expect(f.db.listConversations('/repo')).toHaveLength(1)
    const other=f.runtime.create('/repo').conversation.id;await expect(f.hub.command(other,{type:'attach_run',runId:run.id})).rejects.toThrow('其他对话')
  })
  it('活动或跨项目的记录不能导入，关联后不能重复单任务委派',async()=>{
    const f=fixture(),run=f.db.createRun({workspace:'/repo',title:'历史',objective:'历史'})
    await expect(f.hub.command(f.id,{type:'attach_run',runId:run.id})).rejects.toThrow('先暂停')
    f.db.updateRun(run.id,{status:'paused'});const other=f.db.createRun({workspace:'/other',title:'别处',objective:'历史'});f.db.updateRun(other.id,{status:'paused'})
    await expect(f.hub.command(f.id,{type:'attach_run',runId:other.id})).rejects.toThrow('同一项目')
    await f.hub.command(f.id,{type:'attach_run',runId:run.id})
    f.execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'重新开始',action:{type:'delegate',title:'重复',objective:'历史',workflow:'quick'}}),usage:{inputTokens:1,outputTokens:1,costUsd:.01}});f.runtime.send(f.input())
    expect((await f.settled()).turns[0].error).toContain('已有未交付任务');expect(f.db.listRuns()).toHaveLength(2)
  })
  it('主对话接续旧任务创建关联对话，重复接续返回同一对话',()=>{
    const f=fixture(),run=f.db.createRun({workspace:'/repo',title:'旧任务',objective:'保持'});f.db.updateRun(run.id,{status:'failed'})
    const id=f.hub.continueRun(run.id);expect(f.hub.continueRun(run.id)).toBe(id);expect(f.runtime.get(id).runs[0].id).toBe(run.id);expect(f.db.listRuns()).toHaveLength(1)
  })
  it('目标控制校验归属与版本；自然语言控制只接受当前明确的关联目标',async()=>{
    const f=fixture(),goal=f.db.createGoal({...goalInput,workspace:'/repo'},'stable');f.db.updateGoal(goal.goal.id,{status:'paused'});await f.hub.command(f.id,{type:'attach_goal',goalId:goal.goal.id})
    const snapshot=f.hub.get(f.id).goals[0];f.db.updateGoal(goal.goal.id,{terminalReason:'状态更新'})
    await expect(f.hub.command(f.id,{type:'goal_command',goalId:goal.goal.id,revision:snapshot.revision,command:'resume'})).rejects.toThrow('状态已变化')
    const fresh=f.hub.get(f.id).goals[0];await f.hub.command(f.id,{type:'goal_command',goalId:goal.goal.id,revision:fresh.revision,command:'resume'});await waitFor(()=>f.db.listRuns()[0]?.status==='awaiting_approval')
    f.execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'准备暂停',action:{type:'pause_goal',goalId:goal.goal.id}}),usage:{inputTokens:1,outputTokens:1,costUsd:.01}});f.runtime.send(f.input('暂停这个长期目标'));await f.settled()
    expect(f.goals.get(goal.goal.id)?.goal.status).toBe('paused');expect(f.db.listRuns()[0].status).toBe('paused')
  })
  it('只读状态接入去重持久化通知，不开启修复或产生任务',async()=>{
    const f=fixture();await f.hub.command(f.id,{type:'refresh_github'});await f.hub.refreshGitHub(f.id)
    expect(f.hub.get(f.id).events.filter(event=>event.kind==='github')).toHaveLength(1);expect(f.followup.get('/repo')).toBeNull();expect(f.db.listRuns()).toHaveLength(0)
    f.github.workflowRuns=[{id:1,workflowName:'测试',title:'测试',status:'completed',conclusion:'failure',branch:'main',headCommit:'a'.repeat(40),event:'push',url:'https://github.com/example/repo/actions/runs/1',updatedAt:'2026-11-30T00:00:00Z'}]
    await f.hub.refreshGitHub(f.id);expect(f.hub.get(f.id).events.filter(event=>event.kind==='github')).toHaveLength(2)
    expect(new ConversationActivitiesService(f.db,f.goals,f.followup,f.source,new DeliveryService(f.db,f.workspace,()=>{})).get(f.id).github.delivery?.workflowRuns[0].conclusion).toBe('failure')
  })
  it('停止状态接入使迟到网络结果失效，保留最后快照',async()=>{
    const f=fixture();await f.hub.command(f.id,{type:'refresh_github'})
    let finish!:(value:GitHubDeliveryStatus)=>void;f.source.inspectGitHubDelivery.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    const reading=f.hub.refreshGitHub(f.id);await waitFor(()=>!!finish)
    await f.hub.command(f.id,{type:'stop_github'});finish({...f.github,message:'迟到'});await reading
    expect(f.hub.get(f.id).github.enabled).toBe(false);expect(f.hub.get(f.id).github.delivery?.message).toBe('无检查')
  })
  it('GitHub 读取失败不会抹掉原快照或伪造检查通过',async()=>{
    const f=fixture();await f.hub.command(f.id,{type:'refresh_github'});f.source.inspectGitHubDelivery.mockRejectedValueOnce(new Error('离线'))
    await f.hub.refreshGitHub(f.id);expect(f.hub.get(f.id).github.error).toBe('离线');expect(f.hub.get(f.id).github.delivery).toBeDefined()
  })
  it('主助手可只读回查已接入 GitHub 状态，两次模型调用都计入预算',async()=>{
    const f=fixture();await f.hub.command(f.id,{type:'refresh_github'})
    f.execute.mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'读取最新检查',action:{type:'read_github'}}),usage:{inputTokens:1,outputTokens:1,costUsd:.01}})
      .mockResolvedValueOnce({exitCode:0,output:JSON.stringify({message:'当前尚无检查记录',action:{type:'reply'}}),usage:{inputTokens:1,outputTokens:1,costUsd:.01}})
    f.runtime.send(f.input('最新 CI 怎么样','discuss'));const detail=await f.settled()
    expect(detail.turns[0].status).toBe('completed');expect(detail.usage?.modelCalls).toBe(2);expect(f.source.inspectGitHubDelivery).toHaveBeenCalledTimes(2);expect(f.execute.mock.calls.at(-1)![0].prompt).toContain('retrieved_history')
  })
  it('目标关联是整体接续，目标历史运行计入任务总量且不能跨对话拆走',async()=>{
    const f=fixture(),goal=f.db.createGoal({...goalInput,workspace:'/repo'},'stable'),run=f.db.createRun({workspace:'/repo',title:'目标任务',objective:'保持'})
    f.db.updateRun(run.id,{status:'paused'});f.db.updateGoalTask(goal.tasks[0].id,{runId:run.id});f.db.updateGoal(goal.goal.id,{status:'paused'})
    await expect(f.hub.command(f.id,{type:'attach_run',runId:run.id})).rejects.toThrow('整个长期目标')
    const id=f.hub.continueRun(run.id);expect(f.db.conversationResourceOwner('goal',goal.goal.id)).toBe(id);expect(f.db.conversationForRun(run.id)).toBe(id);expect(f.db.conversationUsage(id).tasks).toBe(1)
    expect(activityRevision(f.db.getGoal(goal.goal.id))).toBe(f.hub.get(id).goals[0].revision)
  })
  it('确认开启自动修复后才创建任务，运行归属和所有后续调用沿用对话预算',async()=>{
    const f=fixture();f.github.workflowRuns=[{id:7,workflowName:'测试',title:'失败',status:'completed',conclusion:'failure',branch:'main',headCommit:'a'.repeat(40),event:'push',url:'https://github.com/example/repo/actions/runs/7',updatedAt:'2026-11-30T00:00:00Z'}]
    await f.hub.command(f.id,{type:'refresh_github'});expect(f.db.listRuns()).toHaveLength(0)
    await f.hub.command(f.id,{type:'start_followup',maxAttempts:2})
    await waitFor(()=>f.db.listRuns()[0]?.status==='awaiting_approval')
    const run=f.db.listRuns()[0];expect(f.db.conversationForRun(run.id)).toBe(f.id);expect(f.db.conversationUsage(f.id)).toMatchObject({tasks:1,modelCalls:1})
    await f.followup.tick('/repo');expect(f.db.listRuns()).toHaveLength(1)
    await f.hub.command(f.id,{type:'stop_followup'});expect(f.db.getRunSummary(run.id)).toBeDefined()
  })
  it('自动修复的任务预算耗尽或存在其他未交付任务时不创建半个修复任务',async()=>{
    const f=fixture(),run=f.db.createRun({workspace:'/repo',title:'旧任务',objective:'保留'});f.db.updateRun(run.id,{status:'paused'});await f.hub.command(f.id,{type:'attach_run',runId:run.id})
    f.github.workflowRuns=[{id:7,workflowName:'测试',title:'失败',status:'completed',conclusion:'failure',branch:'main',headCommit:'a'.repeat(40),event:'push',url:'https://github.com/example/repo/actions/runs/7',updatedAt:'2026-11-30T00:00:00Z'}]
    const detail=f.runtime.get(f.id);f.runtime.setPolicy(f.id,{...detail.conversation.policy!,maxTasks:1},detail.conversation.policyVersion!)
    await f.hub.command(f.id,{type:'start_followup',maxAttempts:2});expect(f.db.listRuns()).toHaveLength(1);expect(f.db.getGitHubFollowup('/repo')?.attempts).toBe(0)
    f.db.updateRun(run.id,{status:'completed',resolution:'merged'});await f.followup.tick('/repo');expect(f.db.listRuns()).toHaveLength(1);expect(f.db.getGitHubFollowup('/repo')?.attempts).toBe(0)
  })
  it('提案后出现新的未交付任务时，确认会保留提案并阻止重复目标',async()=>{
    const f=fixture();f.proposal();const turn=(await f.settled()).turns[0]
    const run=f.db.createRun({workspace:'/repo',title:'旧任务',objective:'保留'});f.db.updateRun(run.id,{status:'paused'});await f.hub.command(f.id,{type:'attach_run',runId:run.id})
    await expect(f.hub.command(f.id,{type:'approve_goal',turnId:turn.id})).rejects.toThrow('已有未完成任务')
    expect(f.db.listGoals()).toHaveLength(0);expect(f.db.getConversationTurn(turn.id)?.goalProposal?.state).toBe('pending')
  })
})
