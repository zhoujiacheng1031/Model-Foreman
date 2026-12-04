import { useState } from 'react'
import { Check, CircleHelp, FilePenLine, LoaderCircle, X } from 'lucide-react'
import type { AppSettings, RoleConfig, TaskWorkflow } from '../../shared/contracts'
import type { ConversationInstructionCommand, ConversationTurn } from '../../shared/conversations'
import { effortLabel, executorLabel, modelLabel } from '../../shared/executors'
import { taskWorkflows } from '../../shared/task-workflow'
import './conversation-instructions.css'

export function ConversationClarification({turn,onAnswer}:{turn:ConversationTurn;onAnswer:()=>void}) {
  if(!turn.clarification)return null
  return <section className="conversation-clarification" aria-label="待澄清的需求"><header><CircleHelp size={18}/><b>先补充这些信息</b></header><ol>{turn.clarification.questions.map((question,index)=><li key={index}>{question}</li>)}</ol><button type="button" className="quiet-button" onClick={onAnswer}>在输入框中补充回答</button></section>
}

export function ConversationInstructionsCard({turn,settings,busy,onCommand,onDiscuss}:{
  turn:ConversationTurn;settings:AppSettings;busy:boolean;onCommand:(command:ConversationInstructionCommand)=>Promise<void>;onDiscuss:()=>void
}) {
  const proposal=turn.instructionProposal!
  const [tasks,setTasks]=useState(()=>proposal.tasks.map(({title,objective,workflow})=>({title,objective,workflow})))
  const [version]=useState(turn.version??1),[saving,setSaving]=useState(false),[error,setError]=useState('')
  const pending=proposal.state==='pending',locked=busy||saving
  const submit=async(type:'approve'|'dismiss'|'clarify')=>{
    if(locked)return
    if(type!=='dismiss'&&tasks.some(task=>!task.title.trim()||!task.objective.trim())){setError('请填写任务标题和完整执行指令。');return}
    setSaving(true);setError('')
    try{await onCommand(type==='dismiss'?{type,turnId:turn.id,version}:{type,turnId:turn.id,version,tasks});if(type==='clarify')onDiscuss()}
    catch(value){setError((value instanceof Error?value.message:String(value)).replace(/^Error invoking remote method '[^']+': Error:\s*/i,''))}
    finally{setSaving(false)}
  }
  const roleLabels={planner:'规划',implementer:'执行',reviewer:'审核'} as const
  const configName=(config:RoleConfig)=>`${executorLabel(config.executor)} · ${settings.models[config.executor]?.find(model=>model.id===config.model)?.label??modelLabel(config.model)} · ${effortLabel(config.effort)}`
  const content=<><div className="ci-role-summary" aria-label="任务角色配置，实际参与阶段见任务流程">{(['planner','implementer','reviewer'] as const).map(role=><div key={role}><b>{roleLabels[role]}</b><span>{configName(proposal.roles[role])}</span></div>)}{proposal.kind==='single'&&proposal.execution?.agents.map((config,index)=><div key={`agent-${index}`}><b>执行成员 {index+1}</b><span>{configName(config)}</span></div>)}</div>{proposal.tasks.map((task,index)=><div className="ci-task" key={index}>
    {proposal.kind==='batch'&&<p className="ci-worker">执行者：{task.workerId&&task.workerId!=='default'?`执行成员 ${Number(task.workerId.slice(6))}`:'主执行者'} · {configName(task.workerId&&task.workerId!=='default'?proposal.execution?.agents[Number(task.workerId.slice(6))-1]??proposal.roles.implementer:proposal.roles.implementer)}</p>}
    {pending?<><label><span>{proposal.tasks.length>1?`任务 ${index+1} 标题`:'任务标题'}</span><input aria-label={`任务 ${index+1} 标题`} value={tasks[index].title} maxLength={160} disabled={locked} onChange={event=>setTasks(values=>values.map((value,i)=>i===index?{...value,title:event.target.value}:value))}/></label><label><span>执行指令 · 可直接修改目标、约束与验收要求</span><textarea aria-label={`任务 ${index+1} 执行指令`} value={tasks[index].objective} maxLength={24000} rows={6} disabled={locked} onChange={event=>setTasks(values=>values.map((value,i)=>i===index?{...value,objective:event.target.value}:value))}/></label><label className="ci-workflow"><span>任务流程</span><select aria-label={`任务 ${index+1} 流程`} value={tasks[index].workflow} disabled={locked} onChange={event=>setTasks(values=>values.map((value,i)=>i===index?{...value,workflow:event.target.value as TaskWorkflow}:value))}>{taskWorkflows.map(flow=><option key={flow.id} value={flow.id}>{flow.label}</option>)}</select></label></>:<><h4>{task.title}</h4><p>{task.objective}</p></>}
    <p className="ci-scope">{taskWorkflows.find(flow=>flow.id===(pending?tasks[index].workflow:task.workflow))?.stages} · {taskWorkflows.find(flow=>flow.id===(pending?tasks[index].workflow:task.workflow))?.description}</p>
    {!!task.files.length&&<p className="ci-scope">执行范围：{task.files.join('、')}</p>}
  </div>)}</>
  return <section id={`conversation-instructions-${turn.id}`} className={`conversation-instruction-card ${proposal.state}`} aria-label="执行指令确认"><header><FilePenLine size={18}/><b>{pending?'执行指令 · 等待你确认':proposal.state==='approved'?'执行指令已确认':proposal.state==='dismissed'?'执行指令已取消':proposal.state==='clarifying'?'修改已保存，等待补充澄清':'指令已被后续消息取代'}</b><span>{proposal.tasks.length} 项任务</span></header>
    {pending?<><p className="ci-intro">主助手已整理下列指令。现在还没有创建执行任务，你可以修改后再确认。</p>{content}<p className="ci-note">分工或来源变化后需要重新整理；计划批准、审核和交付仍按各自设置处理。</p>{error&&<p className="ci-error" role="alert">{error}</p>}<footer><button type="button" className="primary" disabled={locked} onClick={()=>void submit('approve')}>{saving?<LoaderCircle size={16} className="spin"/>:<Check size={16}/>}确认指令并委派</button><button type="button" className="quiet-button" disabled={locked} onClick={()=>void submit('clarify')}>继续澄清</button><button type="button" className="quiet-button" disabled={locked} onClick={()=>void submit('dismiss')}><X size={14}/>取消</button></footer></>:<details><summary>查看指令与角色分工</summary>{content}</details>}
  </section>
}
