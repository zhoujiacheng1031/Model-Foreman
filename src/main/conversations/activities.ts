import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { ConversationActivities, ConversationActivityCommand, ConversationDeliveryPreview } from '../../shared/conversations'
import type { DeliveryGuideAction, GoalCommand, RunSummary } from '../../shared/contracts'
import { ForemanDatabase } from '../storage/database'
import type { GoalRuntime } from '../goals/goal-runtime'
import type { GitHubFollowupRuntime } from '../github-followup'
import type { RepositoryService } from '../repository'
import type { DeliveryService } from '../delivery'
import { workspaceContentTree } from '../workspace/content-tree'
import { runOperations } from '../run-operations'

const exec=promisify(execFile)
export const activityRevision=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const active=(run:RunSummary)=>['queued','planning','implementing','verifying','reviewing'].includes(run.status)
const stateLabels:Record<string,string>={queued:'排队中',planning:'规划中',awaiting_approval:'等待批准计划',implementing:'实现中',verifying:'验证中',reviewing:'审核中',awaiting_review_approval:'等待批准审核',active:'进行中',waiting_approval:'等待确认',paused:'已暂停',blocked:'需要处理',completed:'已完成',failed:'失败',cancelled:'已取消'}
const stateLabel=(state:string)=>stateLabels[state]??state
const commandSchema=z.discriminatedUnion('type',[
  z.object({type:z.literal('attach_run'),runId:z.string().uuid()}).strict(),z.object({type:z.literal('attach_goal'),goalId:z.string().uuid()}).strict(),
  z.object({type:z.enum(['approve_goal','dismiss_goal']),turnId:z.string().uuid()}).strict(),
  z.object({type:z.literal('goal_command'),goalId:z.string().uuid(),revision:z.string().regex(/^[a-f0-9]{64}$/),command:z.enum(['pause','resume'])}).strict(),
  z.object({type:z.enum(['refresh_github','stop_github','stop_followup'])}).strict(),z.object({type:z.literal('start_followup'),maxAttempts:z.number().int().min(1).max(5)}).strict()
])

/** Conversation projections and explicit UI actions; execution remains owned by the existing domain services. */
export class ConversationActivitiesService {
  private readonly busy=new Set<string>()
  private readonly refreshing=new Map<string,Promise<void>>()
  private readonly generations=new Map<string,number>()
  private readonly previews=new Map<string,{conversationId:string;fingerprint:string;preview:ConversationDeliveryPreview}>()
  private timer?:ReturnType<typeof setInterval>
  constructor(private readonly db:ForemanDatabase,private readonly goals:GoalRuntime,private readonly followups:GitHubFollowupRuntime,
    private readonly repository:Pick<RepositoryService,'inspect'|'inspectGitHubDelivery'>,private readonly delivery:DeliveryService){}
  start(){if(!this.timer)this.timer=setInterval(()=>{for(const id of this.db.monitoredConversations())void this.refreshGitHub(id).catch(()=>{})},30000)}
  stop(){if(this.timer)clearInterval(this.timer);this.timer=undefined;for(const id of this.db.monitoredConversations())this.bump(id)}
  continueRun(runId:string):string {
    const run=this.db.getRunSummary(runId)
    if(!run)throw new Error('原任务不存在')
    const owner=this.db.conversationForRun(runId)
    if(owner){const conversation=this.db.getConversation(owner);if(conversation?.deletedAt||conversation?.archivedAt)throw new Error('原对话已归档或移至回收站，请先在侧栏“归档与回收站”恢复');return owner}
    if(active(run))throw new Error('请先暂停任务，再从主对话接续')
    runOperations(this.db).assertIdle(runId)
    const goal=this.db.getGoalForRun(runId)
    if(goal){if(goal.goal.status==='active'||goal.tasks.some(task=>task.runId&&this.db.getRunSummary(task.runId)&&active(this.db.getRunSummary(task.runId)!)))throw new Error('请先暂停长期目标，再关联到主对话');for(const task of goal.tasks)for(const id of [...task.runHistoryIds,...(task.runId?[task.runId]:[])])runOperations(this.db).assertIdle(id);return this.db.createConversationForResource('goal',goal.goal.id)}
    return this.db.createConversationForResource('run',runId)
  }
  get(id:string):ConversationActivities {
    const conversation=this.required(id),links=this.db.conversationLinks(id)
    const goals=links.filter(link=>link.kind==='goal').flatMap(link=>{const detail=this.db.getGoal(link.resourceId);return detail?[{...detail,revision:activityRevision(detail)}]:[]})
    const runs=this.db.conversationRuns(id)
    for(const run of runs)this.db.addConversationActivityEvent(id,{kind:'run',resourceId:run.id,key:`run:${run.id}:${run.status}:${run.resolution??'open'}`,message:`${run.title} · ${stateLabel(run.status)}${run.resolution==='merged'?' · 已交付':''}`})
    for(const detail of goals)this.db.addConversationActivityEvent(id,{kind:'goal',resourceId:detail.goal.id,key:`goal:${detail.goal.id}:${detail.goal.status}:${detail.goal.iteration}:${detail.goal.currentTaskId??''}`,message:`${detail.goal.title} · ${stateLabel(detail.goal.status)}${detail.goal.terminalReason?` · ${detail.goal.terminalReason}`:''}`})
    return {goals,github:this.db.conversationGitHub(id),followup:this.db.conversationResourceOwner('followup',conversation.workspace)===id?this.followups.get(conversation.workspace):null,
      events:this.db.conversationActivityEvents(id),candidates:{runs:this.db.listRuns().filter(run=>run.workspace===conversation.workspace&&!active(run)&&!this.db.conversationForRun(run.id)&&!this.db.isRunReferencedByGoal(run.id)),
        goals:this.db.listGoals().filter(goal=>goal.workspace===conversation.workspace&&!['active'].includes(goal.status)&&!this.db.conversationResourceOwner('goal',goal.id)).flatMap(goal=>{const detail=this.db.getGoal(goal.id);return detail?[detail]:[]})}}
  }
  async command(id:string,value:ConversationActivityCommand){
    const command=commandSchema.parse(value),conversation=this.required(id)
    if(conversation.deletedAt||conversation.archivedAt)throw new Error('请先恢复对话，再执行此操作')
    if(this.busy.has(id))throw new Error('正在处理对话操作，请稍后重试')
    this.busy.add(id)
    try {
      if(command.type==='attach_run'){
        const run=this.db.getRunSummary(command.runId)
        if(!run||active(run))throw new Error('请先暂停历史任务，再关联到主对话；原任务和日志不会复制或重跑')
        runOperations(this.db).assertIdle(run.id)
        if(this.db.isRunReferencedByGoal(run.id))throw new Error('目标内的任务请通过关联整个长期目标接续')
        this.db.linkConversationResource(id,'run',run.id)
      }else if(command.type==='attach_goal'){
        const detail=this.db.getGoal(command.goalId)
        if(!detail||detail.goal.status==='active'||detail.tasks.some(task=>task.runId&&this.db.getRunSummary(task.runId)&&active(this.db.getRunSummary(task.runId)!)))throw new Error('请先暂停长期目标和当前任务，再关联到主对话')
        for(const task of detail.tasks)for(const runId of [...task.runHistoryIds,...(task.runId?[task.runId]:[])])runOperations(this.db).assertIdle(runId)
        this.db.linkConversationResource(id,'goal',detail.goal.id)
      }else if(command.type==='approve_goal'){
        const turn=this.db.getConversationTurn(command.turnId)
        if(turn?.conversationId!==id)throw new Error('目标提案不属于当前对话')
        await this.goals.approveConversationGoal(turn.id)
      }else if(command.type==='dismiss_goal'){
        const turn=this.db.getConversationTurn(command.turnId)
        if(turn?.conversationId!==id||turn.goalProposal?.state!=='pending')throw new Error('目标提案状态已变化')
        this.db.updateConversationTurn(turn.id,{goalProposal:{...turn.goalProposal,state:'dismissed'}},['completed'])
      }else if(command.type==='goal_command')await this.commandGoal(id,command.goalId,command.command,command.revision)
      else if(command.type==='refresh_github'){
        this.db.saveConversationGitHub(id,{...this.db.conversationGitHub(id),enabled:true})
        await this.refreshGitHub(id)
      }else if(command.type==='stop_github'){
        this.bump(id);this.db.saveConversationGitHub(id,{...this.db.conversationGitHub(id),enabled:false})
      }else if(command.type==='start_followup'){
        const owner=this.db.conversationResourceOwner('followup',conversation.workspace)
        if(!owner&&this.followups.get(conversation.workspace)?.enabled)throw new Error('请先停止原项目的自动跟进，再从此对话接续')
        this.db.linkConversationResource(id,'followup',conversation.workspace)
        await this.followups.start(conversation.workspace,command.maxAttempts)
        this.db.saveConversationGitHub(id,{...this.db.conversationGitHub(id),enabled:true});await this.refreshGitHub(id)
      }else if(command.type==='stop_followup'){
        if(this.db.conversationResourceOwner('followup',conversation.workspace)!==id)throw new Error('自动跟进不属于当前对话')
        this.followups.stop(conversation.workspace)
      }
      return this.get(id)
    }finally{this.busy.delete(id)}
  }
  async commandGoal(id:string,goalId:string,command:Extract<GoalCommand,'pause'|'resume'>,revision:string){
    this.required(id)
    if(this.db.conversationResourceOwner('goal',goalId)!==id)throw new Error('目标不属于当前对话')
    const detail=this.db.getGoal(goalId)
    if(!detail||activityRevision(detail)!==revision)throw new Error('目标状态已变化，请检查最新状态后重试')
    if(!['pause','resume'].includes(command))throw new Error('请在长期目标详情处理此操作')
    if(command==='pause'&&!['active','waiting_approval'].includes(detail.goal.status))throw new Error('目标当前不可暂停')
    if(command==='resume'&&detail.goal.status!=='paused')throw new Error('目标当前不可直接恢复，请检查目标详情')
    await this.goals.command(goalId,command)
  }
  async refreshGitHub(id:string):Promise<void>{
    this.required(id)
    if(this.refreshing.has(id))return this.refreshing.get(id)!
    const generation=this.generations.get(id)??0
    const operation=(async()=>{
      const previous=this.db.conversationGitHub(id)
      if(!previous.enabled)return
      try {
        const workspace=this.required(id).workspace
        const [repository,delivery]=await Promise.all([this.repository.inspect(workspace),this.repository.inspectGitHubDelivery(workspace)])
        if((this.generations.get(id)??0)!==generation||!this.db.conversationGitHub(id).enabled)return
        const error=delivery.errors?.join('；')||(!delivery.authenticated?delivery.message:undefined)
        this.db.saveConversationGitHub(id,{enabled:true,repository,delivery,checkedAt:new Date().toISOString(),error})
        const pr=delivery.pullRequest
        const summary=error||`${pr?`PR #${pr.number} · ${pr.state} · ${pr.reviewDecision??'待评审'}`:delivery.message} · ${delivery.workflowRuns.length} 条 CI 记录`
        const key=activityRevision([repository.branch,repository.fullHead??repository.head,pr?.number,pr?.state,pr?.headCommit,pr?.reviewDecision,pr?.checks,delivery.workflowRuns.map(run=>[run.id,run.status,run.conclusion,run.attempt]),error])
        this.db.addConversationActivityEvent(id,{kind:'github',key:`github:${key}`,message:summary})
      }catch(error){if((this.generations.get(id)??0)===generation)this.db.saveConversationGitHub(id,{...previous,error:error instanceof Error?error.message:String(error)})}
    })().finally(()=>this.refreshing.delete(id))
    this.refreshing.set(id,operation);return operation
  }
  async previewDelivery(id:string,runId:string):Promise<ConversationDeliveryPreview>{
    this.ownedRun(id,runId)
    const before=await this.deliveryFingerprint(id,runId)
    const guide=await this.delivery.guide(runId),step=guide.steps.find(step=>step.status==='ready')
    if(!step)throw new Error('当前没有可执行的交付步骤，请先处理前置条件')
    const fingerprint=await this.deliveryFingerprint(id,runId)
    if(before!==fingerprint)throw new Error('读取交付预览期间任务或源项目已变化，请重新检查')
    const preview:ConversationDeliveryPreview={id:randomUUID(),runId,guide,expiresAt:new Date(Date.now()+300000).toISOString(),confirmationPhrase:['merge_branch','cleanup'].includes(step.key)?step.actionLabel??step.title:''}
    for(const [key,value] of this.previews)if(value.preview.runId===runId||Date.parse(value.preview.expiresAt)<Date.now())this.previews.delete(key)
    this.previews.set(preview.id,{conversationId:id,fingerprint,preview});return preview
  }
  async executeDelivery(id:string,previewId:string,action:DeliveryGuideAction,confirmation:string):Promise<ConversationDeliveryPreview|null>{
    const saved=this.previews.get(previewId)
    if(!saved||saved.conversationId!==id)throw new Error('交付预览已失效，请重新检查')
    this.previews.delete(previewId)
    const preview=saved.preview
    this.ownedRun(id,preview.runId)
    if(Date.parse(preview.expiresAt)<Date.now()||preview.guide.steps.find(step=>step.status==='ready')?.key!==action)throw new Error('交付步骤或预览已失效，请重新检查')
    if(preview.confirmationPhrase&&confirmation!==preview.confirmationPhrase)throw new Error('请输入当前步骤的确认文字')
    if(await this.deliveryFingerprint(id,preview.runId)!==saved.fingerprint)throw new Error('任务或源项目已变化，请重新预览交付')
    const result=await this.delivery.executeStep(preview.runId,action)
    const goal=this.db.getGoalForRun(preview.runId)
    if(goal)await this.goals.tick(goal.goal.id)
    return 'steps' in result?this.previewDelivery(id,preview.runId):null
  }
  private async deliveryFingerprint(id:string,runId:string){
    const run=this.ownedRun(id,runId)
    if(!run.executionWorkspace)throw new Error('任务缺少隔离工作区')
    const [sourceTree,taskTree,head,index,status]=await Promise.all([workspaceContentTree(run.workspace),workspaceContentTree(run.executionWorkspace),
      exec('git',['-C',run.workspace,'rev-parse','HEAD']),exec('git',['-C',run.workspace,'diff','--cached','--binary']),exec('git',['-C',run.workspace,'status','--porcelain=v1','-z'])])
    return activityRevision([run,sourceTree,taskTree,head.stdout,index.stdout,status.stdout])
  }
  private ownedRun(id:string,runId:string){this.required(id);const run=this.db.conversationRuns(id).find(run=>run.id===runId);if(!run)throw new Error('任务不属于当前对话');return run}
  private required(id:string){const conversation=this.db.getConversation(id);if(!conversation)throw new Error('对话不存在');return conversation}
  private bump(id:string){this.generations.set(id,(this.generations.get(id)??0)+1)}
}
