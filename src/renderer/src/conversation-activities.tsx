import { useEffect, useRef, useState } from 'react'
import type { ConversationActivities, ConversationActivityCommand, ConversationDeliveryPreview, ConversationTurn } from '../../shared/conversations'
import { checkOutcome, isGitHubNavigationUrl, sameCommit } from '../../shared/github-feedback'
import { cycleDialogFocus } from './dialog-focus'
import './conversation-activities.css'

const statusLabels:Record<string,string>={active:'进行中',waiting_approval:'等待确认',paused:'已暂停',blocked:'需要处理',completed:'已完成',failed:'失败',cancelled:'已取消',pending:'等待依赖',ready:'待执行',running:'执行中',invalidated:'证据已失效'}
const errorText=(value:unknown)=>(value instanceof Error?value.message:String(value)).replace(/^Error invoking remote method '[^']+': Error:\s*/i,'')
export function ConversationActivitiesPanel({id,refreshKey,onChanged,onOpenGoal,onOpenRun}:{id:string;refreshKey?:string;onChanged:()=>void;onOpenGoal:(id:string)=>void;onOpenRun:(id:string)=>void}){
  const [value,setValue]=useState<ConversationActivities|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[candidate,setCandidate]=useState(''),[attempts,setAttempts]=useState(3)
  const alive=useRef(true),sequence=useRef(0)
  useEffect(()=>{
    if(!window.foreman.getConversationActivities)return
    alive.current=true;let reading=false
    const refresh=async()=>{if(reading)return;reading=true;const version=sequence.current;try{const next=await window.foreman.getConversationActivities!(id);if(alive.current&&version===sequence.current)setValue(next)}catch(e){if(alive.current)setError(errorText(e))}finally{reading=false}}
    void refresh();const timer=setInterval(()=>void refresh(),3000)
    return()=>{alive.current=false;clearInterval(timer);sequence.current++}
  },[id,refreshKey])
  if(!window.foreman.getConversationActivities||!window.foreman.commandConversationActivity)return null
  const command=async(input:ConversationActivityCommand)=>{if(busy)return;setBusy(true);setError('');sequence.current++;try{const next=await window.foreman.commandConversationActivity!(id,input);if(alive.current){setValue(next);setCandidate('');onChanged()}}catch(e){if(alive.current)setError(errorText(e))}finally{if(alive.current)setBusy(false)}}
  const github=value?.github,delivery=github?.delivery,repo=github?.repository,pr=delivery?.pullRequest
  const openRemote=(url:string)=>{if(isGitHubNavigationUrl(url))void window.foreman.openRepositoryRemote(url).catch(e=>{if(alive.current)setError(errorText(e))})}
  return <section className="conversation-activities" aria-label="对话项目协作">
    <header className="conversation-collaboration-heading"><h2>项目协作 <small>{value?`${value.goals.length} 个目标`:'正在读取…'}</small></h2>{github?.enabled&&<strong>PR／CI 状态已接入</strong>}</header>
      {value&&!value.goals.length&&<p className="context-detail-note">当前对话还没有关联目标，可在下方关联已有任务或目标。</p>}
      {value?.goals.map(detail=><article className="conversation-goal" key={detail.goal.id} aria-label={`关联目标：${detail.goal.title}`}><header><b>{detail.goal.title}</b><strong>{statusLabels[detail.goal.status]}</strong></header><p>{detail.goal.objective}</p><small>{detail.tasks.filter(task=>task.status==='completed').length}/{detail.tasks.length} 项成功标准 · {detail.goal.iteration}/{detail.goal.maxIterations} 次循环</small>
        <ol>{detail.tasks.map((task,index)=><li key={task.id}><span>{index+1}. {task.title} · {statusLabels[task.status]}</span>{task.runId&&<button className="quiet-button" onClick={()=>onOpenRun(task.runId!)}>查看关联任务</button>}</li>)}</ol>
        {detail.goal.terminalReason&&<p role="status">{detail.goal.terminalReason}</p>}
        <footer>{['active','waiting_approval','paused'].includes(detail.goal.status)&&<button className="quiet-button" disabled={busy} onClick={()=>void command({type:'goal_command',goalId:detail.goal.id,revision:detail.revision,command:detail.goal.status==='paused'?'resume':'pause'})}>{detail.goal.status==='paused'?'继续目标':'暂停目标'}</button>}<button className="quiet-button" onClick={()=>onOpenGoal(detail.goal.id)}>目标详情与预算</button></footer>
      </article>)}
      <section className="conversation-github" aria-label="对话 PR 与 CI 状态"><b>PR／CI</b><p>{github?.enabled?'状态每 30 秒读取一次，不会因此启动修复。':'接入当前项目的 PR、CI 与评审状态。'}</p>
        {github?.checkedAt&&<small>检查于 {new Date(github.checkedAt).toLocaleString('zh-CN')} · {repo?.branch??'未知分支'} · {(repo?.fullHead??repo?.head)?.slice(0,10)??'未知提交'}</small>}
        {github?.error&&<p className="conversation-error" role="status">状态读取异常：{github.error}。保留上次快照，请重新检查。</p>}
        {pr&&<p><button className="quiet-button" onClick={()=>openRemote(pr.url)}>PR #{pr.number} · {pr.title}</button><span>{pr.state} · {pr.reviewDecision??'待评审'}</span>{pr.headCommit&&<small>PR 提交 {pr.headCommit.slice(0,10)}</small>}</p>}
        {pr&&repo&&!sameCommit(pr.headCommit,repo.fullHead??repo.head)&&<p role="status">PR 与当前本地提交不同，检查结果只对应上方 PR 提交。</p>}
        {pr?.checks.map((check,index)=><div className="conversation-ci" key={`${check.name}:${index}`}><span>{check.name}</span><span>{({failed:'失败',running:'运行中',passed:'通过',neutral:'待确认'})[checkOutcome(check.status,check.conclusion)]}</span></div>)}
        {delivery?.workflowRuns.slice(0,5).map(run=><div className="conversation-ci" key={run.id}><button className="quiet-button" onClick={()=>openRemote(run.url)}>{run.workflowName}</button><span>{({failed:'失败',running:'运行中',passed:'通过',neutral:'待确认'})[checkOutcome(run.status,run.conclusion)]} · {run.branch} · {run.headCommit?.slice(0,10)??'未知提交'}</span></div>)}
        {delivery&&!pr&&!delivery.workflowRuns.length&&<p>{delivery.message}</p>}
        <footer><button className="quiet-button" disabled={busy} onClick={()=>void command({type:'refresh_github'})}>{github?.enabled?'刷新 PR／CI':'接入 PR／CI 状态'}</button>{github?.enabled&&<button className="quiet-button" disabled={busy} onClick={()=>void command({type:'stop_github'})}>停止状态接入</button>}</footer>
        {((github?.enabled&&repo?.provider==='github')||value?.followup)&&<details><summary>自动修复跟进</summary><p>开启后，系统可按现有审批设置创建本地修复任务，计入此对话预算；交付和推送仍需确认。</p>{value?.followup&&<p role="status">{value.followup.message}</p>}<label>最多修复轮次<select aria-label="对话自动修复轮次" disabled={busy||value?.followup?.enabled} value={attempts} onChange={e=>setAttempts(Number(e.target.value))}>{[1,2,3,4,5].map(n=><option key={n}>{n}</option>)}</select></label><button className="quiet-button" disabled={busy||(!value?.followup?.enabled&&(!delivery?.authenticated||!!github?.error))} onClick={()=>void command(value?.followup?.enabled?{type:'stop_followup'}:{type:'start_followup',maxAttempts:attempts})}>{value?.followup?.enabled?'停止自动修复':'确认开启自动修复'}</button>{value?.followup?.runId&&<button className="quiet-button" onClick={()=>onOpenRun(value.followup!.runId!)}>打开修复任务</button>}</details>}
      </section>
      <details className="conversation-history-import"><summary>关联已有任务与目标</summary><p>沿用原记录、工作区和日志，不复制或重跑。执行中的记录请先暂停。关联后，后续调用计入对话预算；历史调用用量不补算。长期目标改为逐项确认本地交付。</p><select aria-label="选择历史任务或目标" value={candidate} disabled={busy} onChange={e=>setCandidate(e.target.value)}><option value="">请选择同一项目的记录</option>{value?.candidates.runs.map(run=><option key={run.id} value={`run:${run.id}`}>任务 · {run.title} · {statusLabels[run.status]??run.status}</option>)}{value?.candidates.goals.map(detail=><option key={detail.goal.id} value={`goal:${detail.goal.id}`}>目标 · {detail.goal.title} · {statusLabels[detail.goal.status]}</option>)}</select><button className="quiet-button" disabled={busy||!candidate} onClick={()=>{const [kind,id]=candidate.split(':');void command(kind==='goal'?{type:'attach_goal',goalId:id}:{type:'attach_run',runId:id})}}>关联所选记录</button></details>
      <details><summary>项目动态 · {value?.events.length??0}</summary><ol className="conversation-activity-events">{value?.events.map(event=><li key={event.id}><time>{new Date(event.at).toLocaleTimeString('zh-CN')}</time><span>{event.message}</span></li>)}</ol></details>
      {error&&<p className="conversation-error" role="alert">{error}</p>}{!value&&!error&&<p role="status">正在读取协作状态…</p>}
  </section>
}

export function ConversationGoalProposal({turn,busy,onCommand}:{turn:ConversationTurn;busy:boolean;onCommand:(command:ConversationActivityCommand)=>void}){
  const proposal=turn.goalProposal
  if(!proposal)return null
  return <section className="conversation-goal-proposal" aria-label="长期目标提案"><b>{proposal.input.title}</b><p>{proposal.input.objective}</p><ol>{proposal.input.successCriteria.map((criterion,index)=><li key={index}>{criterion}</li>)}</ol>{proposal.input.constraints.length>0&&<p>约束：{proposal.input.constraints.join('；')}</p>}<small>最多 {proposal.input.maxIterations} 次循环，每项最多 {proposal.input.maxTaskAttempts} 次尝试；每项完成后需确认交付。{proposal.input.tokenBudget?` Token 上限 ${proposal.input.tokenBudget}。`:''}{proposal.input.costBudgetUsd?` 费用上限 $${proposal.input.costBudgetUsd}。`:''}{proposal.input.timeBudgetSeconds?` 时间上限 ${proposal.input.timeBudgetSeconds} 秒。`:''}</small>
    {proposal.state==='pending'?<footer><button className="primary" disabled={busy||!window.foreman.commandConversationActivity} onClick={()=>onCommand({type:'approve_goal',turnId:turn.id})}>确认目标并开始</button><button className="quiet-button" disabled={busy||!window.foreman.commandConversationActivity} onClick={()=>onCommand({type:'dismiss_goal',turnId:turn.id})}>暂不创建</button></footer>:<p role="status">{proposal.state==='approved'?'目标已创建，请在摘要的“项目协作”中查看。':'本提案未创建目标。'}</p>}
  </section>
}

export function ConversationDeliveryDialog({conversationId,runId,onClose,onChanged}:{conversationId:string;runId:string;onClose:()=>void;onChanged:()=>void}){
  const ref=useRef<HTMLDialogElement>(null),alive=useRef(true)
  const [preview,setPreview]=useState<ConversationDeliveryPreview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[confirmation,setConfirmation]=useState(''),[finished,setFinished]=useState(false)
  useEffect(()=>{alive.current=true;ref.current?.showModal();return()=>{alive.current=false}},[])
  const refresh=async()=>{setBusy(true);setError('');setConfirmation('');try{const next=await window.foreman.previewConversationDelivery!(conversationId,runId);if(alive.current)setPreview(next)}catch(e){if(alive.current){setPreview(null);setError(errorText(e))}}finally{if(alive.current)setBusy(false)}}
  useEffect(()=>{void refresh()},[conversationId,runId])
  const step=preview?.guide.steps.find(step=>step.status==='ready')
  const execute=async()=>{if(!preview||!step||busy)return;setBusy(true);setError('');try{const next=await window.foreman.executeConversationDelivery!(conversationId,preview.id,step.key,confirmation);if(alive.current){setPreview(next);setConfirmation('');if(!next)setFinished(true);onChanged()}}catch(e){if(alive.current){setPreview(null);setError(errorText(e))}}finally{if(alive.current)setBusy(false)}}
  return <dialog ref={ref} className="conversation-delivery-dialog" aria-label="对话内交付向导" onCancel={e=>{e.preventDefault();if(!busy)onClose()}} onKeyDown={cycleDialogFocus}>
    <header><b>任务交付 · 逐步确认</b><button className="quiet-button" disabled={busy} onClick={onClose}>关闭</button></header><div className="conversation-delivery-body"><p>检查本任务与源项目改动，每次执行一个就绪步骤。推送与 PR 操作继续使用项目交付预览。</p>
      {preview&&<><p>源项目：暂存 {preview.guide.sourceChanges.staged} · 未暂存 {preview.guide.sourceChanges.unstaged} · 未跟踪 {preview.guide.sourceChanges.untracked}</p><p>任务文件：{preview.guide.taskFiles.join('、')||'无待提交文件'}</p><ol>{preview.guide.steps.map(value=><li key={value.key} className={value.status}><b>{value.title} · {({done:'完成',ready:'就绪',pending:'等待前置步骤',attention:'需要处理'})[value.status]}</b><p>{value.description}</p></li>)}</ol>{preview.confirmationPhrase&&<label>输入「{preview.confirmationPhrase}」确认<input aria-label="确认当前交付步骤" value={confirmation} onChange={e=>setConfirmation(e.target.value)} disabled={busy} autoComplete="off" /></label>}<small>此预览有效至 {new Date(preview.expiresAt).toLocaleTimeString('zh-CN')}，项目或任务变化后需重新检查。</small></>}
      {finished&&<p role="status">本地交付已完成，隔离工作区已清理。</p>}{error&&<p className="conversation-error" role="alert">{error}</p>}{busy&&<p role="status">正在检查并处理…</p>}
    </div><footer>{!finished&&<button className="quiet-button" disabled={busy} onClick={()=>void refresh()}>重新检查</button>}{step&&<button className="primary" disabled={busy||!!preview?.confirmationPhrase&&confirmation!==preview.confirmationPhrase} onClick={()=>void execute()}>{step.actionLabel??step.title}</button>}</footer>
  </dialog>
}
