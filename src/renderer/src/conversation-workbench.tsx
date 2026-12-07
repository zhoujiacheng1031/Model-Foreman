import { ConversationWelcome } from './conversation-welcome'
import { ModelPicker } from './model-picker'
import { configForModel, describeModelChoice } from './model-options'
import { ConversationGuide } from './conversation-guide'
import { ConversationClarification, ConversationInstructionsCard } from './conversation-instructions'
import type { ConversationInstructionCommand } from '../../shared/conversations'
import { preferredModels, connectorEnabled } from '../../shared/connector-preferences'
import { ForemanCat } from './foreman-cat'
import type { WorkspaceActivity } from './ide-workspace'
import type { WorkspaceFileRequest } from '../../shared/workspace-files'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, Check, ChevronDown, ChevronRight, CircleHelp, FileDiff, FolderOpen, GitBranch, LoaderCircle, MessageSquare, Pause, Play, Plus, Search, Settings2, Square, Workflow } from 'lucide-react'
import type { AppSettings, ExecutorCapability, RoleConfig, RunCommand, RunSummary, WorkspaceInspection, GoalSummary, MemoryEntry } from '../../shared/contracts'
import type { Conversation, ConversationDetail, ConversationJob, ConversationActivityCommand } from '../../shared/conversations'
import { executorLabel, modelLabel } from '../../shared/executors'
import { runStatusLabel } from './run-presentation'
import { ReviewDeliveryGate } from './task-workflow'
import { reviewDeliveryBlockers } from '../../shared/review-policy'
import { DiffPanel } from './diff-view'
import './conversation-workbench.css'
import { mergeConversationDetails, receiveConversationStream } from './conversation-state'
import { ConversationCoordination } from './conversation-coordination'
import { ConversationGoalProposal, ConversationDeliveryDialog } from './conversation-activities'
import { WorkflowPresetPicker } from './workflow-presets'
import { workflowPresetState } from '../../shared/workflow-presets'
import { ConversationContextCard } from './conversation-context-card'
import { ProjectWorkspaceSidebar, type WorkspaceProject } from './project-workspace-sidebar'
import type { RepositoryInspection } from '../../shared/contracts'
import type { ConversationManagementCommand } from '../../shared/conversations'
import { conversationScope, sortConversations } from '../../shared/conversation-management'
import { ConversationManagementDialog, ConversationLibrary, type ConversationMenuAction } from './conversation-management'

const activeRun = (run: RunSummary) => ['queued','planning','implementing','verifying','reviewing'].includes(run.status)
const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error:\s*/i, '')
const storageKey = (workspace: string, id: string) => `foreman:conversation:${encodeURIComponent(workspace)}:${id}`
function readStored(key: string) { try { return window.localStorage.getItem(key) ?? '' } catch { return '' } }

export function ConversationWorkbench({ settings, capabilities = [], onOpenRun, onOpenGoal, onLegacy, requestedId, onRequestedHandled, active=true, auxiliaryLabel='工作区', children, onEnterChat, onSelectWorkflow, onConfigureWorkflow, onBeforeSend, projects, repository, projectRuns, selectedRunId, workspaceBusy, onProject, onProjectConversation, onProjects, onBranches, activity,scopeRunId,onScope,onOpenFile,onNavigate,editorBar,goals,selectedGoalId,memories,memoryFilter,onMemoryFilter,onActivity,sidebarFooter,historyRevision=0 }: {
  historyRevision?:number
  onActivity?:(activity:WorkspaceActivity)=>void;sidebarFooter?:ReactNode
  goals?:GoalSummary[];selectedGoalId?:string;memories?:MemoryEntry[];memoryFilter?:string;onMemoryFilter?:(status:string)=>void
  activity?:WorkspaceActivity;scopeRunId?:string;onScope?:(id:string)=>void;onOpenFile?:(input:WorkspaceFileRequest)=>void;onNavigate?:(view:'runs'|'scm'|'goals'|'memory')=>void;editorBar?:ReactNode
  projects: WorkspaceProject[]; repository: RepositoryInspection; projectRuns: RunSummary[]; selectedRunId?: string; workspaceBusy?: boolean; onProject: (workspace:string)=>void; onProjectConversation:(workspace:string,id?:string)=>void; onProjects:(anchor?:HTMLElement)=>void; onBranches:(name?:string)=>void
  capabilities?: ExecutorCapability[]
  settings: AppSettings; onOpenRun: (id: string) => void; onOpenGoal: (id:string)=>void; onLegacy: () => void; requestedId?:string; onRequestedHandled?:()=>void; active?:boolean; auxiliaryLabel?:string; children?:ReactNode; onEnterChat?:()=>void; onBeforeSend?: () => Promise<void>; onSelectWorkflow?: (id: string) => Promise<void>; onConfigureWorkflow?: () => void
}) {
  const workspace = settings.workspace
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [selected, setSelected] = useState(() => readStored(storageKey(workspace, 'selected')))
  const [detail, setDetail] = useState<ConversationDetail | null>(null)
  const [draft, setDraft] = useState(() => readStored(storageKey(workspace, `draft:${selected || 'new'}`)))
  const [mode, setMode] = useState<'auto' | 'discuss'>('auto')
  const [newModel, setNewModel] = useState(settings.roles.planner)
  const [targetRunId, setTargetRunId] = useState('')
  const [pending, setPending] = useState(false)
  const [deliveryRunId,setDeliveryRunId]=useState('')
  const [contextVisible,setContextVisible]=useState(false)
  const [guideOpen,setGuideOpen]=useState(false),[modelOpenRequest,setModelOpenRequest]=useState(0)
  const [sourceError,setSourceError]=useState('')
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [managementTarget,setManagementTarget]=useState<{conversation:Conversation;action:'rename'|'delete'}|null>(null)
  const [libraryOpen,setLibraryOpen]=useState(false),[conversationRevision,setConversationRevision]=useState(0)
  const [managementError,setManagementError]=useState(''),[managingId,setManagingId]=useState('')
  const selectedRef = useRef(selected); selectedRef.current = selected
  const alive = useRef(true), sequence = useRef(0), request = useRef<{ id: string; text: string; mode: 'auto' | 'discuss'; conversationId: string; targetRunId?: string } | undefined>(undefined)
  const scroll = useRef<HTMLDivElement>(null), follow = useRef(true)
  const input = useRef<HTMLTextAreaElement>(null)
  const workflowMenu = useRef<HTMLDetailsElement>(null)
  useEffect(()=>{
    if(!contextVisible)return
    const outside=(event:PointerEvent)=>{const card=document.querySelector('.conversation-context');if(card&&getComputedStyle(card).position==='absolute'&&!card.contains(event.target as Node)&&!(event.target as Element).closest?.('.context-toggle'))setContextVisible(false)}
    const escape=(event:KeyboardEvent)=>{if(!event.defaultPrevented&&event.key==='Escape'&&!document.querySelector('dialog[open]'))setContextVisible(false)}
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape)
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)}
  },[contextVisible])
  useEffect(() => {
    const menu = workflowMenu.current
    if (!menu) return
    if (!active) menu.open = false
    const outside = (event: PointerEvent) => { if (menu.open && !menu.contains(event.target as Node)) menu.open = false }
    const escape = (event: KeyboardEvent) => { if (menu.open && event.key === 'Escape') { event.preventDefault(); menu.open = false; menu.querySelector('summary')?.focus() } }
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [active, onConfigureWorkflow])
  useLayoutEffect(() => {
    const node = input.current
    if (!node || !active) return
    const resize = () => { node.style.height = '0px'; const height = node.scrollHeight; node.style.height = `${Math.min(144, Math.max(38, height))}px`; node.style.overflowY = height > 144 ? 'auto' : 'hidden' }
    resize()
    let width = node.clientWidth
    const observer = new ResizeObserver(() => { if (node.clientWidth !== width) { width = node.clientWidth; resize() } })
    observer.observe(node)
    return () => observer.disconnect()
  }, [draft, active])
  const thinking = detail?.turns.some(turn => ['thinking','delegating'].includes(turn.status)) ?? false
  const canStopReply = detail?.turns.some(turn => turn.status === 'thinking') ?? false
  const openRuns = detail?.runs.filter(run => (run.resolution ?? 'open') === 'open') ?? []
  useEffect(() => window.foreman.onConversationStream?.(event => {
    if (alive.current && selectedRef.current === event.conversationId) setDetail(previous => receiveConversationStream(previous, event))
  }), [])

  useEffect(() => {
    alive.current = true
    void window.foreman.listConversations(workspace).then(values => {
      if (!alive.current) return
      setConversations(values); setLoaded(true)
      if (selectedRef.current && !values.some(value => value.id === selectedRef.current)) { setSelected(''); setDetail(null) }
    }).catch(value => { if (alive.current) { setError(message(value)); setLoaded(true) } })
    return () => { alive.current = false; sequence.current++ }
  }, [workspace])

  useEffect(()=>{
    if(!historyRevision)return
    let disposed=false
    void window.foreman.listConversations(workspace).then(values=>{if(!disposed)setConversations(values)}).catch(()=>{if(!disposed)setError('导入历史已保存，对话列表刷新未完成，请重新打开项目。')})
    return()=>{disposed=true}
  },[historyRevision,workspace])

  useEffect(() => {
    const id = selected, current = ++sequence.current
    setDetail(null); setTargetRunId(''); setDeliveryRunId(''); setError(''); setSourceError(''); setDraft(readStored(storageKey(workspace, `draft:${id || 'new'}`))); follow.current = true
    try { window.localStorage.setItem(storageKey(workspace, 'selected'), id) } catch { setError('无法保存当前对话位置；消息仍会保存到本地数据库。') }
    if (!id) return
    let disposed = false, reading = false
    const refresh = async () => {
      if (reading) return
      reading = true
      try {
        const value = await window.foreman.getConversation(id)
        if (!disposed && alive.current && current === sequence.current) setDetail(previous => mergeConversationDetails(previous, value))
      } catch (value) { if (!disposed && alive.current && current === sequence.current) setError(message(value)) }
      finally { reading = false }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 1500)
    return () => { disposed = true; clearInterval(timer) }
  }, [selected, workspace])

  const manage = async (conversation:Conversation,command:ConversationManagementCommand) => {
    setManagingId(conversation.id);setManagementError('')
    try {
      const updated=await window.foreman.manageConversation(conversation.id,command)
      if(!alive.current)return
      if(updated.workspace===workspace){
        const merge=(values:Conversation[])=>sortConversations([...values.filter(value=>value.id!==updated.id),...(conversationScope(updated)==='active'?[updated]:[])])
        const values=merge(conversations)
        setConversations(merge)
        if(selectedRef.current===updated.id){
          if(conversationScope(updated)!=='active')select(values[0]?.id??'')
          else setDetail(previous=>previous?.conversation.id===updated.id?{...previous,conversation:updated}:previous)
        }
      }
      setConversationRevision(value=>value+1)
    } finally {if(alive.current)setManagingId('')}
  }
  const conversationAction=(conversation:Conversation,action:ConversationMenuAction)=>{
    if(managingId)return
    if(action==='rename'||action==='delete'){setManagementTarget({conversation,action});return}
    void manage(conversation,action==='pin'?{type:'pin',pinned:!conversation.pinnedAt}:{type:'archive',archived:!conversation.archivedAt}).catch(value=>{if(alive.current)setManagementError(message(value))})
  }

  const progress = detail?.turns.map(turn => `${turn.id}:${turn.status}:${turn.version ?? 0}`).join('|') + (detail?.runs.map(run => `${run.id}:${run.status}:${run.updatedAt}`).join('|') ?? '')
  useEffect(() => {
    const pane=scroll.current;if(!follow.current||!pane)return
    const latest=detail?.turns.at(-1),preview=latest?.instructionProposal?.state==='pending'?document.getElementById(`conversation-instructions-${latest.id}`):null
    if(preview)pane.scrollTop+=preview.getBoundingClientRect().top-pane.getBoundingClientRect().top-12
    else pane.scrollTop=pane.scrollHeight
  }, [progress,active])
  const refreshList = async () => { const values = await window.foreman.listConversations(workspace); if (alive.current) setConversations(values) }
  const updateDraft = (value: string, id = selected) => {
    setDraft(value)
    try { window.localStorage.setItem(storageKey(workspace, `draft:${id || 'new'}`), value) } catch { setError('草稿未能保存到本机，请保留输入内容。') }
  }
  const select = (id: string) => { selectedRef.current = id; setSelected(id) }
  const create = async () => {
    setPending(true); setError('')
    try {
      let value = await window.foreman.createConversation(workspace)
      if (JSON.stringify(value.conversation.model) !== JSON.stringify(selectedModel)) value = await window.foreman.setConversationModel(value.conversation.id, selectedModel)
      if (!alive.current) return
      select(value.conversation.id); onEnterChat?.(); await refreshList()
    }
    catch (value) { if (alive.current) setError(message(value)) } finally { if (alive.current) setPending(false) }
  }
  const send = async () => {
    const text = draft.trim()
    if (!text || pending || thinking) return
    setPending(true); setError(''); follow.current = true
    const original = selected
    try {
      await onBeforeSend?.()
      if (!alive.current) return
      let id = original
      if (!id) {
        let created = await window.foreman.createConversation(workspace)
        if (JSON.stringify(created.conversation.model) !== JSON.stringify(selectedModel)) created = await window.foreman.setConversationModel(created.conversation.id, selectedModel)
        id = created.conversation.id
        if (!alive.current) return
        try { window.localStorage.setItem(storageKey(workspace, `draft:${id}`), text) } catch { /* The send result will determine whether the draft can clear. */ }
        if (selectedRef.current === original) select(id)
      }
      const previous = request.current
      const target = targetRunId || (openRuns.length === 1 ? openRuns[0].id : undefined)
      const attempt = previous?.conversationId === id && previous.text === text && previous.mode === mode && previous.targetRunId === target ? previous : { id: crypto.randomUUID(), text, mode, conversationId: id, targetRunId: target }
      request.current = attempt
      const value = await window.foreman.sendConversationMessage({ conversationId: id, requestId: attempt.id, text, mode, targetRunId: target })
      if (!alive.current) return
      if (selectedRef.current === id) { setDetail(previous => mergeConversationDetails(previous, value)); updateDraft('', id) }
      else { try { window.localStorage.removeItem(storageKey(workspace, `draft:${id}`)) } catch { /* Sent message remains in SQLite. */ } }
      if (!original) { try { window.localStorage.removeItem(storageKey(workspace, 'draft:new')) } catch { /* Message is already durable. */ } }
      request.current = undefined
      await refreshList()
    } catch (value) { if (alive.current) setError(message(value)) }
    finally { if (alive.current) setPending(false) }
  }
  const addSources = async () => {
    if(pending||thinking)return
    setPending(true);setSourceError('')
    try{
      let id=selectedRef.current
      if(!id){
        let created=await window.foreman.createConversation(workspace)
        if(JSON.stringify(created.conversation.model)!==JSON.stringify(selectedModel))created=await window.foreman.setConversationModel(created.conversation.id,selectedModel)
        id=created.conversation.id
        if(!alive.current)return
        try{window.localStorage.setItem(storageKey(workspace,`draft:${id}`),draft)}catch{}
        select(id);setDetail(created);await refreshList()
      }
      const value=await window.foreman.chooseConversationSources(id)
      if((value.conversation.sourceVersion??0)!==(detail?.conversation.sourceVersion??0))request.current=undefined
      if(alive.current&&selectedRef.current===id)setDetail(previous=>mergeConversationDetails(previous,value))
      await refreshList()
    }catch(value){if(alive.current)setSourceError(message(value))}finally{if(alive.current)setPending(false)}
  }
  const removeSource = async (sourceId:string) => {
    if(!selected||pending||thinking)return
    const id=selected;setPending(true);setSourceError('')
    try{const value=await window.foreman.removeConversationSource(id,sourceId);request.current=undefined;if(alive.current&&selectedRef.current===id)setDetail(previous=>mergeConversationDetails(previous,value))}
    catch(value){if(alive.current)setSourceError(message(value))}finally{if(alive.current)setPending(false)}
  }
  const operate = async (run: RunSummary, command: RunCommand) => {
    if (!detail) return
    const id = detail.conversation.id
    setPending(true); setError('')
    try { const value = await window.foreman.commandConversationRun({ conversationId: id, runId: run.id, revision: detail.revisions[run.id], command }); if (alive.current && selectedRef.current === id) setDetail(previous => mergeConversationDetails(previous, value)) }
    catch (value) {
      if (alive.current && selectedRef.current === id) {
        setError(message(value))
        void window.foreman.getConversation(id).then(next => { if (alive.current && selectedRef.current === id) setDetail(previous => mergeConversationDetails(previous, next)) }).catch(() => {})
      }
    } finally { if (alive.current) setPending(false) }
  }
  const changeModel = async (config:RoleConfig) => {
    if(pending||thinking||(selected&&!detail)||JSON.stringify(config)===JSON.stringify(selectedModel))return
    if (!detail) { setNewModel(config); return }
    const id = detail.conversation.id
    setPending(true); setError('')
    try { const next = await window.foreman.setConversationModel(id, config); if (alive.current && selectedRef.current === id) setDetail(previous=>mergeConversationDetails(previous,next)); await refreshList() }
    catch (value) { if (alive.current&&selectedRef.current===id) setError(message(value)) } finally { if (alive.current) setPending(false) }
  }
  const refreshDetail = async () => { const id=selectedRef.current;if(!id)return;try{const next=await window.foreman.getConversation(id);if(alive.current&&selectedRef.current===id)setDetail(previous=>mergeConversationDetails(previous,next))}catch(value){if(alive.current)setError(message(value))} }
  const commandInstructions=async(command:ConversationInstructionCommand)=>{
    const id=selectedRef.current;if(!id||pending||thinking)throw Error('请等待当前回复或操作完成')
    setPending(true)
    try{const next=await window.foreman.commandConversationInstructions(id,command);if(alive.current&&selectedRef.current===id)setDetail(previous=>mergeConversationDetails(previous,next));await refreshList()}
    finally{if(alive.current)setPending(false)}
  }
  const clarifyDraft=(text:string)=>{updateDraft([draft.trim(),text].filter(Boolean).join('\n\n'));input.current?.focus()}
  const activityCommand=async(command:ConversationActivityCommand)=>{if(!selected||pending||!window.foreman.commandConversationActivity)return;const id=selected;setPending(true);setError('');try{await window.foreman.commandConversationActivity(id,command);await refreshDetail()}catch(value){if(alive.current&&selectedRef.current===id)setError(message(value))}finally{if(alive.current)setPending(false)}}
  useEffect(()=>{if(requestedId){if(selectedRef.current!==requestedId)select(requestedId);onRequestedHandled?.()}},[requestedId])
  const selectedModel = detail?.conversation.model ?? newModel
  const options = Object.entries(settings.models).flatMap(([executor, definitions]) => preferredModels(settings, executor as RoleConfig['executor'], definitions ?? []).map(definition => describeModelChoice(settings,capabilities,null,executor as RoleConfig['executor'],definition)))

  return <div className="conversation-workspace">
    <ProjectWorkspaceSidebar workspace={workspace} projects={projects} repository={repository} runs={projectRuns} conversations={conversations} selected={selected} selectedRunId={!active&&auxiliaryLabel==='任务工作区'?selectedRunId:undefined} busy={pending||!!workspaceBusy} loaded={loaded} onSelect={id=>{select(id);onEnterChat?.()}} onNew={()=>void create()} onProject={onProject} onConversation={onProjectConversation} onOpenRun={onOpenRun} onProjects={onProjects} onBranches={onBranches} onLegacy={onLegacy} activity={activity} scopeRunId={scopeRunId} onScope={onScope} onOpenFile={onOpenFile} onNavigate={onNavigate} goals={goals} selectedGoalId={selectedGoalId} onOpenGoal={onOpenGoal} memories={memories} memoryFilter={memoryFilter} onMemoryFilter={onMemoryFilter} onActivity={onActivity} footer={sidebarFooter} onConversationAction={conversationAction} onOpenLibrary={()=>setLibraryOpen(true)} conversationRevision={conversationRevision+historyRevision} managementError={managementError} managingId={managingId}/>
    <div className="ide-editor">{editorBar}

    <section className={`conversation-main${contextVisible?' context-open':''}`} aria-label="主对话" hidden={!active}>
      <header className="conversation-heading"><span><ForemanCat size={19} /><b>{detail?.conversation.title ?? '新对话'}</b>{detail?.conversation.importSource&&<small className="conversation-import-badge">导入自 {detail.conversation.importSource.provider==='claude'?'Claude Code':detail.conversation.importSource.provider==='codex'?'Codex':'Pi'}</small>}</span><div className="conversation-heading-actions"><button type="button" className="quiet-button conversation-guide-trigger" aria-label="打开操作引导" onClick={()=>setGuideOpen(true)}><CircleHelp size={16}/><span>操作引导</span></button><button className="quiet-button context-toggle" aria-label="上下文摘要" aria-expanded={contextVisible} onClick={()=>setContextVisible(!contextVisible)}><FileDiff size={15}/>摘要</button></div></header>
      <div className="conversation-stage"><div className="conversation-chat">
      {detail && <ConversationCoordination detail={detail} onSaved={value => { if (selectedRef.current === value.conversation.id) setDetail(previous => mergeConversationDetails(previous,value)) }} />}
      <div className="conversation-messages" ref={scroll} onScroll={() => { const node = scroll.current; if (node) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 100 }}>
        <ConversationWelcome workspace={workspace} ready={loaded&&(!selected||detail?.conversation.id===selected)} detail={detail}/>
        {detail?.turns.map(turn => <article className="conversation-turn" id={`conversation-turn-${turn.id}`} key={turn.id}>
          <div className="conversation-user"><span>你</span><p>{turn.text}</p>{turn.mode === 'discuss' && <small>仅讨论</small>}</div>
          <div className="conversation-assistant"><span><ForemanCat size={16} />主助手<small>{modelLabel(turn.model.model)}{turn.usage ? ` · ${(turn.usage.inputTokens + turn.usage.outputTokens).toLocaleString()} tokens${turn.usage.costUsd !== undefined ? ` · $${turn.usage.costUsd.toFixed(3)}` : ''}` : ''}</small></span>
            {(turn.response || turn.partialResponse) && <p className={turn.status === 'thinking' ? 'conversation-streaming' : ''}>{turn.response || turn.partialResponse}</p>}
            {turn.status === 'thinking' && <div className="conversation-thinking" role="status"><LoaderCircle size={16} className="spin" />{turn.partialResponse ? '正在回复…' : '正在理解需求与项目上下文…'}</div>}
            {turn.status === 'delegating' && <p role="status">{turn.intervention ? '正在安全处理任务操作…' : '正在委派任务…'}</p>}
            {turn.intervention && <div className={`conversation-intervention ${turn.intervention.status}`} role="status"><b>{({ received: '已收到', waiting: '等待应用', applied: '已应用', blocked: '尚未应用' })[turn.intervention.status]} · {detail.runs.find(run => run.id === turn.intervention!.runId)?.title ?? '关联任务'}</b><p>{turn.intervention.message}</p>{turn.intervention.instructions && <details><summary>查看补充要求</summary><p>{turn.intervention.instructions}</p></details>}</div>}
            {turn.error && <p className="conversation-error" role="alert">{turn.error}</p>}
            {turn.clarification&&<ConversationClarification turn={turn} onAnswer={()=>clarifyDraft(turn.clarification!.questions.map((question,index)=>`${index+1}. ${question}\n回答：`).join('\n\n'))}/>}
            {turn.instructionProposal&&<ConversationInstructionsCard turn={turn} settings={settings} busy={pending||thinking} onCommand={commandInstructions} onDiscuss={()=>clarifyDraft('请基于我刚保存的执行指令修改，先澄清仍不明确的内容，再整理一份新的指令供我确认。')}/>}
            {turn.goalProposal&&<ConversationGoalProposal turn={turn} busy={pending} onCommand={command=>void activityCommand(command)} />}
            {turn.suggestedDeliveryRunId&&<button className="quiet-button" onClick={()=>setDeliveryRunId(turn.suggestedDeliveryRunId!)}>打开关联任务交付向导</button>}
            {turn.runId && (detail.runs.find(run => run.id === turn.runId) ? <ConversationTaskCard run={detail.runs.find(run => run.id === turn.runId)!} busy={pending} onCommand={command => void operate(detail.runs.find(run => run.id === turn.runId)!, command)} onDelivery={()=>setDeliveryRunId(turn.runId!)} onOpen={() => onOpenRun(turn.runId!)} /> : <p>关联任务记录已不可用；本段对话仍保留。</p>)}
            {turn.runIds?.map(id => { const run = detail.runs.find(run => run.id === id); return run ? <ConversationTaskCard key={id} run={run} job={detail.jobs?.find(job => job.runId === id)} busy={pending} onCommand={command => void operate(run,command)} onDelivery={()=>setDeliveryRunId(id)} onOpen={() => onOpenRun(id)} /> : <p key={id}>关联任务记录已不可用，委派记录保留。</p> })}
          </div>
        </article>)}
        {!!detail?.linkedRunIds?.length&&<section className="conversation-linked-runs" aria-label="接续与目标任务"><h2>接续与目标任务 · 沿用原工作区和日志</h2>{detail.linkedRunIds.map(id=>{const run=detail.runs.find(run=>run.id===id);return run?<ConversationTaskCard key={id} run={run} busy={pending} onCommand={command=>void operate(run,command)} onDelivery={()=>setDeliveryRunId(id)} onOpen={()=>onOpenRun(id)} />:null})}</section>}
      </div>
      <form className="conversation-composer" onSubmit={event => { event.preventDefault(); void send() }}>
      <div className="conversation-composer-context" aria-label="对话工作区">
        <button type="button" aria-label="选择对话项目" title={workspace} onClick={event=>onProjects(event.currentTarget)}><FolderOpen size={16}/><span>{workspace.split(/[\\/]/).filter(Boolean).at(-1)}</span><ChevronDown size={12}/></button>
        <button type="button" aria-label="查看项目分支" onClick={()=>onBranches()}><GitBranch size={15}/><span>{repository.branch||'未连接 Git'}</span></button>
          {onConfigureWorkflow && <details ref={workflowMenu} className="conversation-workflow-menu"><summary aria-label={`协作分工：${workflowPresetState(settings).label}`} title={`协作分工：${workflowPresetState(settings).label}`}><Workflow size={15} /><span>分工 · {workflowPresetState(settings).label}</span><ChevronDown size={12} /></summary><div className="conversation-workflow-choice"><b>新任务分工</b>{settings.workflowPresets?.length ? <WorkflowPresetPicker settings={settings} disabled={pending || thinking} onSelect={id => {
            if (!onSelectWorkflow) return
            setPending(true); setError('')
            void onSelectWorkflow(id).then(() => { if (workflowMenu.current) workflowMenu.current.open = false }).catch(value => { if (alive.current) setError(message(value)) }).finally(() => { if (alive.current) setPending(false) })
          }} /> : <p>保存常用的客户端与模型分工，后续任务可直接复用。</p>}<button type="button" className="quiet-button" onClick={() => { if (workflowMenu.current) workflowMenu.current.open = false; onConfigureWorkflow() }}><Settings2 size={14} />配置组合</button><small>已启动任务保留原分工，主助手模型单独选择。</small></div></details>}
      </div>
        {error && <p className="conversation-error" role="alert">{error}</p>}
        {!!openRuns.length && <label className="conversation-task-target"><span>任务目标</span><select aria-label="本次消息关联的任务" value={targetRunId} disabled={pending || thinking} onChange={event => setTargetRunId(event.target.value)}><option value="">{openRuns.length === 1 ? `${openRuns[0].title} · ${runStatusLabel(openRuns[0])}` : '请选择任务，或先讨论明确目标'}</option>{openRuns.length>1&&openRuns.map(run => <option key={run.id} value={run.id}>{run.title} · {runStatusLabel(run)}</option>)}</select></label>}
        <textarea ref={input} aria-label="给主助手发送消息" placeholder="描述目标、提出问题，或继续讨论…" value={draft} maxLength={16000} onChange={event => updateDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void send() } }} rows={1} />
        {!connectorEnabled(settings,selectedModel.executor)&&<p className="cc-error" role="status">当前连接器已停用，请选择其他模型或在连接器中重新启用。</p>}<footer><div><button type="button" className="conversation-attach" aria-label="添加对话来源" title="添加文件或参考资料" disabled={pending||thinking} onClick={()=>{setContextVisible(true);void addSources()}}><Plus size={19}/></button><select aria-label="对话模式" value={mode} disabled={pending || thinking} onChange={event => setMode(event.target.value as typeof mode)}><option value="auto">自动委派</option><option value="discuss">仅讨论</option></select><ModelPicker label="主助手模型" disabled={pending || thinking || (!!selected && !detail)} value={selectedModel} options={options} openRequest={modelOpenRequest} configuration={{value:selectedModel,onApply:config=>void changeModel(config)}} onSelect={choice => void changeModel(configForModel(selectedModel,choice))}/>

        </div>
          {thinking ? <button type="button" className="quiet-button" disabled={pending || !canStopReply} onClick={() => { if (!selected) return; setPending(true); void window.foreman.stopConversationReply(selected).then(value => { if (alive.current && selectedRef.current === value.conversation.id) setDetail(previous => mergeConversationDetails(previous, value)) }).catch(value => { if (alive.current) setError(message(value)) }).finally(() => { if (alive.current) setPending(false) }) }}><Square size={15} />{canStopReply ? '停止回复' : '正在处理任务'}</button> : <button className="primary conversation-send" type="submit" aria-label="发送消息" disabled={!connectorEnabled(settings,selectedModel.executor) || !draft.trim() || pending || !loaded || (!!selected && !detail)}>{pending ? <LoaderCircle className="spin" size={17} /> : <ArrowUp size={18} />}</button>}
        </footer>
      </form>
      <p className="conversation-composer-hint">Enter 发送 · Shift + Enter 换行<span>{mode === 'discuss' ? '仅讨论' : '自动委派'}</span></p>
      </div><ConversationContextCard workspace={workspace} repository={repository} detail={detail} active={active} busy={pending||thinking} sourceError={sourceError} onAdd={()=>void addSources()} onRemove={id=>void removeSource(id)} onOpenRun={onOpenRun} onOpenGoal={onOpenGoal} activityRefreshKey={progress} onActivitiesChanged={()=>void refreshDetail()}/></div>
    </section>
    {!active&&<section className="conversation-tool" aria-label={auxiliaryLabel}>{children}</section>}
    </div>
    {libraryOpen&&<ConversationLibrary workspace={workspace} projects={projects} revision={conversationRevision} onClose={()=>setLibraryOpen(false)} onManage={manage} onAction={conversationAction}/>}
    {managementTarget&&<ConversationManagementDialog key={managementTarget.conversation.id+managementTarget.action} {...managementTarget} onClose={()=>setManagementTarget(null)} onSubmit={command=>manage(managementTarget.conversation,command)}/>}
    {active&&guideOpen&&<ConversationGuide settings={settings} assistant={selectedModel} busy={pending||thinking||!loaded||(!!selected&&!detail)} onClose={()=>setGuideOpen(false)} onChooseAssistant={()=>setModelOpenRequest(value=>value+1)} onConfigureWorkflow={onConfigureWorkflow}/>}
    {active&&detail&&deliveryRunId&&<ConversationDeliveryDialog key={`${detail.conversation.id}:${deliveryRunId}`} conversationId={detail.conversation.id} runId={deliveryRunId} onClose={()=>setDeliveryRunId('')} onChanged={()=>void refreshDetail()} />}
  </div>
}

function ConversationTaskCard({ run, job, busy, onCommand, onOpen, onDelivery }: { run: RunSummary; job?: ConversationJob; busy: boolean; onCommand: (command: RunCommand) => void; onOpen: () => void; onDelivery:()=>void }) {
  const [feedback, setFeedback] = useState(''), [accepted, setAccepted] = useState(false)
  const [inspection, setInspection] = useState<WorkspaceInspection | null>(null), [inspecting, setInspecting] = useState(false), [error, setError] = useState('')
  useEffect(() => { setAccepted(false); setInspection(null) }, [run.updatedAt])
  const inspect = async () => { setInspecting(true); setError(''); try { setInspection(await window.foreman.inspectRun(run.id)) } catch (value) { setError(message(value)) } finally { setInspecting(false) } }
  return <section className="conversation-task" id={`conversation-task-${run.id}`} aria-label={`委派任务：${run.title}`}>
    <header><span>{activeRun(run) ? <LoaderCircle className="spin" size={17} /> : run.status === 'completed' ? <Check size={17} /> : <MessageSquare size={17} />}<b>{run.title}</b></span><strong>{job?.state === 'waiting' ? '等待调度' : runStatusLabel(run)}</strong></header>
    {job?.message && <p className="conversation-job-message">{job.message}</p>}
    {run.fileScope && <p className="conversation-task-scope">文件范围：{run.fileScope.join('、')}{run.executionModels ? ` · ${executorLabel(run.executionModels.implementer.executor)} / ${modelLabel(run.executionModels.implementer.model)}` : ''}</p>}
    <p>{run.status === 'completed' ? run.implementationReport?.summary ?? '任务执行已完成，请检查验证与交付状态。' : run.contract?.summary ?? '已委派到任务系统，正在准备计划。'}</p>
    {run.status === 'awaiting_approval' && run.contract && <><details className="conversation-plan-preview" open><summary>实施计划 · {run.contract.steps.length} 步</summary><ol>{run.contract.steps.map(step => <li key={step.id}><b>{step.title}</b><p>{step.description}</p><small>验收：{step.acceptanceCriteria.join('；')}</small></li>)}</ol>{!!run.contract.risks.length && <p>风险：{run.contract.risks.join('；')}</p>}</details><button className="primary" disabled={busy} onClick={() => onCommand({ type: 'approve_plan', contract: run.contract! })}>批准计划并执行</button></>}
    {run.verification && <div className="conversation-evidence"><b>独立验证 · {run.verification.status === 'passed' ? '通过' : run.verification.status === 'failed' ? '失败' : '已跳过'}</b>{run.verification.checks.map((check,index) => <div key={index}><code>{check.command}</code><span>{check.passed ? '通过' : '失败'}</span></div>)}</div>}
    {run.reviewDecision && <p>审核：{run.reviewDecision.summary}</p>}
    {run.status === 'awaiting_review_approval' && <><ReviewDeliveryGate run={run} accepted={accepted} busy={busy} onAccept={setAccepted} onReverify={() => onCommand({ type: 'reverify' })} /><button className="primary" disabled={busy || !!reviewDeliveryBlockers(run, accepted).length} onClick={() => onCommand({ type: 'approve_review', acceptSkippedVerification: accepted })}>批准审核结果</button></>}
    {['awaiting_approval','awaiting_review_approval','paused'].includes(run.status) && <div className="conversation-task-feedback"><textarea aria-label={`补充任务要求：${run.title}`} placeholder={run.status === 'paused' ? '补充要求后恢复，也可直接恢复原任务…' : '补充约束或修改意见…'} value={feedback} onChange={event => setFeedback(event.target.value)} maxLength={16000} rows={2} /><button className="quiet-button" disabled={busy || (!feedback.trim() && run.status !== 'paused')} onClick={() => { const value = feedback.trim(); onCommand(run.status === 'awaiting_approval' ? { type: 'replan', feedback: value } : run.status === 'awaiting_review_approval' ? { type: 'request_changes', feedback: value } : { type: 'resume', instructions: value || undefined }) }}>{run.status === 'paused' ? <Play size={14} /> : null}{run.status === 'paused' ? feedback.trim() ? '补充并恢复任务' : '恢复任务' : run.status === 'awaiting_approval' ? '修改计划' : '要求返工'}</button></div>}
    {run.error && <p className="conversation-error">{run.error}</p>}
    {run.status === 'completed' && (run.resolution ?? 'open') === 'open' && <p className="conversation-delivery-note">实现已完成。查看变更后，在交付向导中确认合并、推送与 PR 操作。</p>}
    {run.fileScope && run.status === 'completed' && (run.resolution ?? 'open') === 'open' && <div className="conversation-task-feedback"><span>源分支已有其他任务的改动时，先在本任务工作区更新基线，再重新验证与审核。</span><button className="quiet-button" disabled={busy} onClick={() => onCommand({ type:'refresh_source' })}>更新基线并重新验收</button></div>}
    <footer>{run.status==='completed'&&(run.resolution??'open')==='open'&&window.foreman.previewConversationDelivery&&<button className="quiet-button" onClick={onDelivery}>在对话中交付</button>}{activeRun(run) && job?.state !== 'waiting' && <button className="quiet-button" disabled={busy} onClick={() => onCommand({ type: 'pause' })}><Pause size={14} />暂停任务</button>}<button className="quiet-button" disabled={inspecting || job?.state === 'waiting'} onClick={() => void inspect()}><FileDiff size={14} />{inspecting ? '正在读取…' : '查看变更'}</button><button className="quiet-button" onClick={onOpen}>任务详情与交付<ChevronRight size={14} /></button></footer>
    {error && <p className="conversation-error" role="alert">{error}</p>}{inspection && <div className="conversation-diff"><button className="quiet-button" onClick={() => setInspection(null)}>收起变更</button><DiffPanel inspection={inspection} loading={false} /></div>}
  </section>
}
