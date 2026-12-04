import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, MessageSquare, Workflow, X } from 'lucide-react'
import type { AppSettings, RoleConfig, RoleKey } from '../../shared/contracts'
import { effortLabel, executorLabel, modelLabel } from '../../shared/executors'
import { cycleDialogFocus } from './dialog-focus'
import './conversation-guide.css'

export function ConversationGuide({settings,assistant,busy,onClose,onChooseAssistant,onConfigureWorkflow}:{
  settings:AppSettings;assistant:RoleConfig;busy:boolean;onClose:()=>void;onChooseAssistant:()=>void;onConfigureWorkflow?:()=>void
}) {
  const dialog=useRef<HTMLDialogElement>(null),heading=useRef<HTMLHeadingElement>(null)
  const [step,setStep]=useState(0)
  useLayoutEffect(()=>{const opener=document.activeElement as HTMLElement|null,surface=dialog.current;surface?.showModal();return()=>{surface?.close();opener?.focus({preventScroll:true})}},[])
  useLayoutEffect(()=>{heading.current?.focus({preventScroll:true})},[step])
  const name=(config:RoleConfig)=>settings.models[config.executor]?.find(model=>model.id===config.model)?.label??modelLabel(config.model)
  const roles:Array<[RoleKey,string,string]>=[['planner','规划','把已确认的指令拆成实施计划与验收步骤。'],['implementer','执行','按计划在隔离工作区完成修改。'],['reviewer','审核','检查实现结果与问题，独立验证另行显示。']]
  return <dialog ref={dialog} className="conversation-guide" aria-label="主对话操作引导" onKeyDown={cycleDialogFocus} onCancel={event=>{event.preventDefault();onClose()}}>
    <header><div><span>操作引导 · {step+1}/3</span><h2>从需求到任务，先看清谁在做什么</h2></div><button type="button" aria-label="关闭操作引导" onClick={onClose}><X size={18}/></button></header>
    <nav aria-label="引导步骤">{['对话主助手','任务协作分工','澄清与确认'].map((label,index)=><button type="button" key={label} aria-current={step===index?'step':undefined} onClick={()=>setStep(index)}><span>{index+1}</span>{label}</button>)}</nav>
    <section><h3 ref={heading} tabIndex={-1}>{['先选负责这段对话的主助手','再看任务中的三个角色','先澄清，再确认执行指令'][step]}</h3>
      {step===0&&<><p>输入框里的模型用于理解需求、回答问题和提出委派建议。它的推理强度与型号放在同一个入口中。</p><article className="cg-assistant"><MessageSquare size={20}/><div><b>当前对话主助手</b><span>{executorLabel(assistant.executor)} · {name(assistant)} · {effortLabel(assistant.effort)}</span></div></article><ol><li>点击底部标有“主助手”的模型入口。</li><li>按连接器、系列选型号，再选该型号支持的推理强度。</li><li>点击“应用”，对这段对话的后续消息生效。</li></ol><button type="button" className="quiet-button" disabled={busy} onClick={()=>{onClose();onChooseAssistant()}}>调整对话主助手 <ArrowRight size={15}/></button></>}
      {step===1&&<><p>底部“协作分工”决定新任务使用的角色。每个角色都可以选不同的客户端、模型和推理强度；已有任务保留启动时的配置。</p><div className="cg-roles">{roles.map(([role,label,description])=><article key={role}><Workflow size={18}/><div><b>{label}</b><span>{executorLabel(settings.roles[role].executor)} · {name(settings.roles[role])} · {effortLabel(settings.roles[role].effort)}</span><p>{description}</p></div></article>)}</div>{!!settings.execution?.agents.length&&<p className="cg-note">当前还配置了 {settings.execution.agents.length} 个并行执行成员，实际分工受依赖和文件范围约束。</p>}{onConfigureWorkflow&&<button type="button" className="quiet-button" disabled={busy} onClick={()=>{onClose();onConfigureWorkflow()}}>查看或调整协作分工 <ArrowRight size={15}/></button>}</>}
      {step===2&&<><ol className="cg-flow"><li><b>先说明目标</b><p>主助手会就影响结果的缺失信息追问；你可以继续补充约束和验收要求。</p></li><li><b>检查整理后的指令</b><p>自动委派模式会先显示可编辑的执行指令。确认后才创建任务；仅讨论模式用于沟通，不创建执行任务。</p></li><li><b>跟进计划、验证和交付</b><p>在任务卡中查看进展，按当前批准设置确认计划或审核结果。提交、合并等交付操作在交付向导中处理。</p></li></ol><p className="cg-note">更改主助手模型或 effort，不会替换任务的规划、执行和审核分工。</p></>}
    </section>
    <footer><button type="button" className="quiet-button" disabled={step===0} onClick={()=>setStep(step-1)}><ArrowLeft size={15}/>上一步</button>{step<2?<button type="button" className="primary" onClick={()=>setStep(step+1)}>下一步<ArrowRight size={15}/></button>:<button type="button" className="primary" onClick={onClose}><Check size={16}/>开始使用</button>}</footer>
  </dialog>
}
