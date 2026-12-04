import { createHash } from 'node:crypto'
import type { AppSettings } from '../../shared/contracts'
import type { ConversationBatchTask, ConversationInstructionCommand, ConversationTurn } from '../../shared/conversations'
import { ForemanDatabase } from '../storage/database'
import { conversationInstructionCommandSchema } from './protocol'
import { fileScope, overlaps } from '../parallel/dependencies'
import { conversationScope } from '../../shared/conversation-management'
import { ConversationBudgetError, defaultConversationPolicy } from './policy'

function settingsHash(settings:AppSettings):string {
  const configs=[...Object.values(settings.roles),...(settings.execution?.agents??[])]
  const models=configs.map(config=>settings.models[config.executor]?.find(model=>model.id===config.model))
  return createHash('sha256').update(JSON.stringify([settings.roles,settings.execution,settings.verification,settings.approvals,settings.maxReviewLoops,models])).digest('hex')
}

/** New-task instructions are inert data until the user approves an exact, editable preview. */
export class ConversationInstructions {
  constructor(private db:ForemanDatabase,private start:(id:string)=>unknown,private tick:()=>void){}
  propose(turn:ConversationTurn,kind:'single'|'batch',tasks:ConversationBatchTask[]) {
    const settings=this.db.getSettings(),conversation=this.db.getConversation(turn.conversationId)!
    const usage=this.db.conversationUsage(turn.conversationId)
    if(usage.blockedReason)throw new ConversationBudgetError(usage.blockedReason)
    if(usage.tasks+tasks.length>(conversation.policy??defaultConversationPolicy).maxTasks)throw new ConversationBudgetError('本批任务将超过对话任务总数上限，请调整预算后重试')
    const existing=this.db.conversationRuns(turn.conversationId).filter(run=>(run.resolution??'open')==='open')
    if(kind==='single'&&existing.length)throw Error('当前对话已有未交付任务，请先处理该任务或在新对话委派独立工作')
    if(kind==='batch'){
      const scopes=tasks.map(task=>task.files.map(fileScope))
      for(let index=0;index<tasks.length;index++){
        if(existing.some(run=>overlaps(run.fileScope??[],scopes[index]))||scopes.slice(0,index).some(scope=>overlaps(scope,scopes[index])))throw Error('任务文件范围重叠或现有任务未声明范围，请先处理原任务或拆分为不重叠的文件范围')
        const worker=tasks[index].workerId;if(worker&&worker!=='default'&&!settings.execution?.agents[Number(worker.slice(6))-1])throw Error('执行者配置不存在，请重新检查任务分工')
      }
    }
    this.db.updateConversationTurn(turn.id,{instructionProposal:{kind,state:'pending',tasks,roles:settings.roles,execution:settings.execution,settingsHash:settingsHash(settings),sourceVersion:conversation.sourceVersion??0}},['thinking'])
  }
  supersede(conversationId:string,exceptId:string) {
    for(const turn of this.db.conversationTurns(conversationId))if(turn.id!==exceptId&&turn.instructionProposal?.state==='pending')this.db.updateConversationTurn(turn.id,{instructionProposal:{...turn.instructionProposal,state:'superseded'}},['completed'])
  }
  async command(conversationId:string,input:ConversationInstructionCommand,verifySources:(id:string)=>unknown) {
    const command=conversationInstructionCommandSchema.parse(input)
    let turn=this.db.getConversationTurn(command.turnId),proposal=turn?.instructionProposal
    if(!turn||turn.conversationId!==conversationId||!proposal||turn.mode!=='auto')throw Error('执行指令不属于当前对话')
    if(proposal.state==='approved'&&command.type==='approve'){
      if(JSON.stringify(command.tasks)!==JSON.stringify(proposal.tasks.map(({title,objective,workflow})=>({title,objective,workflow}))))throw Error('执行指令已经确认，修改要求请接续原任务')
      return
    }
    if(proposal.state!=='pending'||turn.version!==command.version||turn.status!=='completed')throw Error('执行指令已变化，请查看最新内容')
    if(command.type==='dismiss'){this.db.updateConversationTurn(turn.id,{instructionProposal:{...proposal,state:'dismissed'}},['completed']);return}
    if(command.tasks.length!==proposal.tasks.length)throw Error('任务数量已变化，请重新整理执行指令')
    if(command.type==='clarify'){this.db.updateConversationTurn(turn.id,{instructionProposal:{...proposal,state:'clarifying',tasks:proposal.tasks.map((task,index)=>({...task,...command.tasks[index]}))}},['completed']);return}
    await verifySources(turn.id)
    turn=this.db.getConversationTurn(command.turnId);proposal=turn?.instructionProposal
    if(!turn||turn.version!==command.version||proposal?.state!=='pending')throw Error('执行指令已变化，请查看最新内容')
    const conversation=this.db.getConversation(conversationId)!
    if(conversationScope(conversation)!=='active')throw Error('请先恢复对话，再确认执行指令')
    if(this.db.conversationTurns(conversationId).at(-1)?.id!==turn.id||(conversation.sourceVersion??0)!==proposal.sourceVersion)throw Error('对话或来源已更新，请根据最新需求重新整理指令')
    if(settingsHash(this.db.getSettings())!==proposal.settingsHash)throw Error('任务分工或执行设置已变化，请重新整理指令并确认')
    const tasks=proposal.tasks.map((task,index)=>({...task,...command.tasks[index]}))
    if(proposal.kind==='single'){
      const task=tasks[0],run=this.db.delegateConversationTurn(turn.id,{workspace:conversation.workspace,title:task.title,objective:task.objective,workflow:task.workflow},'已确认执行指令并委派任务。',command.version)
      try{this.start(run.id)}catch(error){this.db.updateRun(run.id,{status:'failed',error:error instanceof Error?error.message:String(error)});this.db.updateConversationTurn(turn.id,{error:'任务已创建，但启动失败。请在任务卡中查看原因并恢复。'},['delegating'])}
    }else{this.db.delegateConversationBatch(turn.id,tasks,'已确认执行指令并委派任务。',command.version);this.tick()}
    this.db.updateConversationTurn(turn.id,{status:'completed'},['delegating'])
  }
}
