import { useEffect, useState, type ReactNode } from 'react'
import { Archive, Brain, ChevronDown, ChevronRight, FolderGit2, GitBranch, Layers, MessageSquare, PencilLine, Pin, Plus, Search, Target, Files } from 'lucide-react'
import type { RepositoryInspection, RunSummary, GoalSummary, MemoryEntry } from '../../shared/contracts'
import type { Conversation } from '../../shared/conversations'
import type { WorkspaceFileRequest } from '../../shared/workspace-files'
import type { WorkspaceActivity } from './ide-workspace'
import { primaryActivity, workspaceNavigation } from './workspace-navigation'
import { ConversationActions, type ConversationMenuAction } from './conversation-management'

export interface WorkspaceProject { workspace: string }
const name=(path:string)=>path.split(/[\\/]/).filter(Boolean).at(-1)||path

/** The compact six-page navigation shares a project/conversation tree. */
export function ProjectWorkspaceSidebar({workspace,projects,conversations,selected,busy,loaded,onSelect,onNew,onProjects,onProject,onConversation,onLegacy,selectedRunId,activity='conversations',onActivity,footer,onConversationAction,onOpenLibrary,conversationRevision=0,managementError,managingId}:{
  onConversationAction?:(conversation:Conversation,action:ConversationMenuAction)=>void;onOpenLibrary?:()=>void;conversationRevision?:number;managementError?:string;managingId?:string
  workspace:string;projects:WorkspaceProject[];repository:RepositoryInspection;runs:RunSummary[];conversations:Conversation[];selected:string;selectedRunId?:string;busy:boolean;loaded:boolean
  onSelect:(id:string)=>void;onNew:()=>void;onProject:(workspace:string)=>void;onConversation:(workspace:string,id?:string)=>void;onOpenRun:(id:string)=>void;onProjects:(anchor?:HTMLElement)=>void;onBranches:(name?:string)=>void;onLegacy:()=>void
  goals?:GoalSummary[];selectedGoalId?:string;onOpenGoal?:(id:string)=>void;memories?:MemoryEntry[];memoryFilter?:string;onMemoryFilter?:(status:string)=>void;onActivity?:(activity:WorkspaceActivity)=>void;footer?:ReactNode;activity?:WorkspaceActivity;onNavigate?:(view:'runs'|'goals'|'memory'|'scm')=>void;onOpenFile?:(input:WorkspaceFileRequest)=>void;scopeRunId?:string;onScope?:(id:string)=>void
}) {
  const [query,setQuery]=useState(''),[expanded,setExpanded]=useState<string[]>([workspace])
  const [others,setOthers]=useState<Record<string,Conversation[]>>({}),[errors,setErrors]=useState<Record<string,string>>({})
  const projectKeys=projects.map(project=>project.workspace).join('\0')
  const searching=Boolean(query.trim())
  useEffect(()=>{
    let alive=true
    const targets=projects.filter(project=>project.workspace!==workspace&&(expanded.includes(project.workspace)||searching))
    void Promise.allSettled(targets.map(async project=>({workspace:project.workspace,items:await window.foreman.listConversations(project.workspace)}))).then(results=>{
      if(!alive)return
      results.forEach((result,index)=>{const path=targets[index].workspace;if(result.status==='fulfilled'){setOthers(old=>({...old,[path]:result.value.items}));setErrors(old=>({...old,[path]:''}))}else setErrors(old=>({...old,[path]:'对话读取失败，收起后重新展开可重试'}))})
    })
    return()=>{alive=false}
  },[workspace,projectKeys,expanded,searching,conversationRevision])
  const term=query.trim().toLocaleLowerCase()
  const current=primaryActivity(activity)
  const icons={conversations:MessageSquare,tasks:Layers,explorer:Files,scm:GitBranch,goals:Target,memory:Brain}
  return <aside className="conversation-sidebar project-workspace-sidebar ide-sidebar" aria-label="项目工作区">
    <div className="workspace-sidebar-actions"><button className="workspace-new-chat" disabled={busy} onClick={onNew}><PencilLine size={18}/><span>新对话</span></button><label className="conversation-search"><Search size={16}/><input aria-label="搜索项目或对话" placeholder="搜索项目或对话" value={query} onChange={event=>setQuery(event.target.value)}/></label></div>
    <nav className="workspace-navigation" aria-label="工作区导航">{workspaceNavigation.map(item=>{const Icon=icons[item.id];return <button key={item.id} aria-label={item.label} aria-current={current===item.id?'page':undefined} onClick={()=>onActivity?.(item.id)}><Icon size={16}/><span>{item.label}</span></button>})}</nav>
    <div className="ide-sidebar-content"><section className="workspace-projects" aria-label="项目列表"><div className="workspace-projects-heading"><b>项目</b><button className="quiet-button" aria-label="添加或打开项目" title="添加或打开项目" disabled={busy} onClick={event=>onProjects(event.currentTarget)}><Plus size={17}/></button></div>{projects.map(project=>{
      const active=project.workspace===workspace,list=active?conversations:others[project.workspace]??[],projectMatch=name(project.workspace).toLocaleLowerCase().includes(term)
      const items=list.filter(item=>projectMatch||item.title.toLocaleLowerCase().includes(term)),open=expanded.includes(project.workspace)||searching
      if(term&&!projectMatch&&!items.length&&!errors[project.workspace])return null
      return <section className={`workspace-project${active?' current':''}`} key={project.workspace}><div className="workspace-project-row"><button className="workspace-project-disclosure" aria-label={`${open?'收起':'展开'}项目 ${name(project.workspace)}`} aria-expanded={open} onClick={()=>setExpanded(old=>old.includes(project.workspace)?old.filter(path=>path!==project.workspace):[...old,project.workspace])}>{open?<ChevronDown size={13}/>:<ChevronRight size={13}/>}</button><button className="workspace-project-name" title={project.workspace} aria-current={active?'true':undefined} disabled={busy} onClick={()=>onProject(project.workspace)}><FolderGit2 size={17}/><b>{name(project.workspace)}</b></button><button className="workspace-project-new" aria-label={`在 ${name(project.workspace)} 新建对话`} title="新建对话" disabled={busy} onClick={()=>active?onNew():onConversation(project.workspace)}><Plus size={15}/></button></div>{open&&<div className="workspace-project-conversations">{items.map(item=><div className="workspace-chat-row" key={item.id}><button className="workspace-tree-chat" title={item.title} aria-label={item.title} aria-current={active&&selected===item.id&&activity==='conversations'?'true':undefined} disabled={busy} onClick={()=>active?onSelect(item.id):onConversation(project.workspace,item.id)}>{item.pinnedAt&&<Pin size={12} aria-label="已置顶"/>}<span>{item.title}</span></button>{onConversationAction&&<ConversationActions conversation={item} disabled={!!managingId} onAction={onConversationAction}/>}</div>)}{!list.length&&!errors[project.workspace]&&<p className="ide-side-empty">{(active?!loaded:!Object.hasOwn(others,project.workspace))?'正在读取…':'暂无对话'}</p>}{errors[project.workspace]&&<p className="ide-side-empty" role="status">{errors[project.workspace]}</p>}</div>}</section>
    })}{searching&&!projects.some(project=>name(project.workspace).toLocaleLowerCase().includes(term)||(project.workspace===workspace?conversations:others[project.workspace]??[]).some(item=>item.title.toLocaleLowerCase().includes(term)))&&<p className="ide-side-empty">没有匹配的项目或对话</p>}</section>
    {managementError&&<p className="workspace-conversation-error" role="alert">{managementError}</p>}
    {activity==='tasks'&&selectedRunId&&<div className="workspace-sidebar-note"><button className="quiet-button" onClick={onLegacy}><Plus size={15}/>新建任务草稿</button></div>}
    {activity==='settings'&&<div className="workspace-sidebar-note"><p>设置对所有项目的新任务生效，已启动任务保留原配置。</p></div>}
    </div>{onOpenLibrary&&<button className="workspace-conversation-library" onClick={onOpenLibrary}><Archive size={15}/>归档与回收站</button>}<footer className="workspace-sidebar-footer">{footer}</footer>
  </aside>
}
