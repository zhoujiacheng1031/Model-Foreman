import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, File, Folder, RefreshCw, X, PanelBottomClose, PanelBottomOpen, GitBranch, FileCode2 } from 'lucide-react'
import type { RunEvent, RunSummary, WorkspaceInspection } from '../../shared/contracts'
import type { WorkspaceDirectory, WorkspaceFilePreview, WorkspaceFileRequest } from '../../shared/workspace-files'
import { workspaceTabId } from './workspace-tabs'
import { DiffPanel } from './diff-view'
import { runStatusLabel } from './run-presentation'

export type WorkspaceActivity = 'explorer' | 'conversations' | 'tasks' | 'scm' | 'goals' | 'memory' | 'settings'
export const activityNames: Record<WorkspaceActivity,string> = {explorer:'资源管理器',conversations:'对话',tasks:'任务',scm:'源代码管理',goals:'长期目标',memory:'记忆',settings:'设置'}
export const fileKey = (file: WorkspaceFileRequest) => `${file.runId ?? 'source'}:${file.path}`
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error)

export function WorkspaceFileTree({workspace,runId,onOpen}:{workspace:string;runId?:string;onOpen:(input:WorkspaceFileRequest)=>void}) {
  const [revision,setRevision]=useState(0)
  return <div className="ide-file-tree"><div className="ide-section-heading"><b>文件</b><button className="quiet-button" aria-label="刷新文件树" onClick={()=>setRevision(value=>value+1)}><RefreshCw size={13}/></button></div><Directory key={`${workspace}:${runId}:${revision}`} input={{workspace,runId,path:''}} depth={0} onOpen={onOpen}/></div>
}
function Directory({input,depth,onOpen}:{input:WorkspaceFileRequest;depth:number;onOpen:(input:WorkspaceFileRequest)=>void}) {
  const [value,setValue]=useState<WorkspaceDirectory>(),[error,setError]=useState(''),[expanded,setExpanded]=useState<string[]>([]),[retry,setRetry]=useState(0)
  useEffect(()=>{let alive=true;setError('');setValue(undefined);const read=window.foreman.listWorkspaceFiles;if(!read){setError('文件浏览需要更新桌面客户端');return}void read(input).then(value=>{if(alive)setValue(value)}).catch(error=>{if(alive)setError(errorText(error))});return()=>{alive=false}},[input.workspace,input.runId,input.path,retry])
  if(error)return <div className="ide-side-empty" role="alert">{error}<button className="quiet-button" onClick={()=>setRetry(v=>v+1)}>重试</button></div>
  if(!value)return <p className="ide-side-empty" role="status">正在读取目录…</p>
  return <div role="group">{value.entries.map(entry=><div key={entry.path}><button className="ide-tree-row" style={{paddingLeft:10+depth*14}} title={entry.path} disabled={entry.kind==='symlink'} aria-expanded={entry.kind==='directory'?expanded.includes(entry.path):undefined} onClick={()=>entry.kind==='directory'?setExpanded(old=>old.includes(entry.path)?old.filter(path=>path!==entry.path):[...old,entry.path]):onOpen({...input,path:entry.path})}>{entry.kind==='directory'?<>{expanded.includes(entry.path)?<ChevronDown size={12}/>:<ChevronRight size={12}/>}<Folder size={14}/></>:<><span className="ide-tree-spacer"/><File size={14}/></>}<span>{entry.name}</span>{entry.kind==='symlink'&&<small>链接</small>}</button>{entry.kind==='directory'&&expanded.includes(entry.path)&&<Directory input={{...input,path:entry.path}} depth={depth+1} onOpen={onOpen}/>}</div>)}{!value.entries.length&&<p className="ide-side-empty">空目录</p>}{value.truncated&&<p className="ide-side-empty">当前目录仅显示前 500 项</p>}</div>
}
export function WorkspaceFileEditor({input}:{input:WorkspaceFileRequest}) {
  const [value,setValue]=useState<WorkspaceFilePreview>(),[error,setError]=useState(''),[revision,setRevision]=useState(0)
  useEffect(()=>{let alive=true;setValue(undefined);setError('');void window.foreman.readWorkspaceFile(input).then(value=>{if(alive)setValue(value)}).catch(error=>{if(alive)setError(errorText(error))});return()=>{alive=false}},[input.workspace,input.runId,input.path,revision])
  return <div className="ide-file-editor"><header className="ide-document-heading"><span><FileCode2 size={17}/><b>{input.path}</b><small>{input.runId?'任务工作区':'源项目'} · 只读预览</small></span><button className="quiet-button" onClick={()=>setRevision(v=>v+1)}><RefreshCw size={14}/>刷新</button></header>{error?<p role="alert" className="ide-empty">{error}</p>:!value?<p className="ide-empty" role="status">正在读取文件…</p>:value.binary?<div className="ide-empty">二进制文件 · {value.bytes.toLocaleString()} 字节</div>:<><div className="ide-file-meta">{value.bytes.toLocaleString()} 字节{value.truncated?' · 仅预览前 256 KB':''}</div><div className="ide-code-view" role="region" tabIndex={0} aria-label={`文件内容 ${input.path}`}><pre className="ide-code-lines" aria-hidden="true">{value.text.split('\n').map((_,i)=>i+1).join('\n')}</pre><pre>{value.text}</pre></div></>}</div>
}
export function SourceControlEditor({workspace,run,onOpenTask,repositoryActivity,embedded=false}:{workspace:string;run?:RunSummary;onOpenTask:(id:string)=>void;repositoryActivity?:ReactNode;embedded?:boolean}) {
  const [value,setValue]=useState<WorkspaceInspection|null>(null),[error,setError]=useState(''),[revision,setRevision]=useState(0)
  useEffect(()=>{let alive=true;setValue(null);setError('');void (run?window.foreman.inspectRun(run.id):window.foreman.inspectRepositoryChanges(workspace)).then(value=>{if(alive)setValue(value)}).catch(error=>{if(alive)setError(errorText(error))});return()=>{alive=false}},[workspace,run?.id,revision])
  return <div className={embedded?'workspace-changes-content':'page ide-scm-page workspace-page'}><header className={embedded?'workspace-changes-heading':'page-command-bar'}><div><h2>{run?'任务改动':'本地改动'}</h2><p>{run?'隔离工作区的改动。批准与交付在所属任务中完成。':'源项目的本地改动，与任务工作区分别管理。'}</p></div><button className="quiet-button" onClick={()=>setRevision(v=>v+1)}><RefreshCw size={14}/>刷新变更</button></header><div className={embedded?'':'workspace-page-content'}>{!run&&repositoryActivity&&<details className="workspace-remote-checks"><summary>源项目 · GitHub 与检查</summary>{repositoryActivity}</details>}{error?<p role="alert">{error}</p>:<DiffPanel inspection={value} loading={!value}/>}</div></div>
}
export interface EditorTab {id:string;title:string;kind:'task'|'file';dirty?:boolean}
export function EditorTabs({tabs,active,onSelect,onClose}:{tabs:EditorTab[];active:string;onSelect:(id:string)=>void;onClose:(id:string)=>void}) {
  const bar=useRef<HTMLDivElement>(null)
  useEffect(()=>{bar.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'})},[active,tabs.length])
  // The sidebar owns page navigation. Tabs are useful only for multiple open documents.
  if(tabs.length<2||!tabs.some(tab=>tab.id===active))return null
  return <div className="ide-editor-bar" ref={bar}><div className="ide-editor-tabs" role="tablist" aria-label="工作区文档">{tabs.map((tab,index)=><div className={`ide-editor-tab ${active===tab.id?'selected':''}`} key={tab.id} data-kind={tab.kind==='task'?tab.id.split(':')[0]:tab.kind}><button id={tab.kind==='task'?workspaceTabId(tab.id):`ide-tab-${tab.id.replace(/[^a-zA-Z0-9-]/g,'-')}`} role="tab" aria-selected={active===tab.id} tabIndex={active===tab.id?0:-1} title={tab.title} onClick={()=>onSelect(tab.id)} onKeyDown={event=>{const next=event.key==='ArrowRight'?(index+1)%tabs.length:event.key==='ArrowLeft'?(index+tabs.length-1)%tabs.length:event.key==='Home'?0:event.key==='End'?tabs.length-1:-1;if(next<0)return;event.preventDefault();onSelect(tabs[next].id);event.currentTarget.closest('[role=tablist]')?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()}}>{tab.kind==='file'?<FileCode2 size={14}/>:<File size={14}/>}<span>{tab.title}</span>{tab.dirty&&<i title="草稿已在本机保存">●</i>}</button><button aria-label={`关闭 ${tab.title}`} className="ide-tab-close" onClick={()=>onClose(tab.id)}><X size={12}/></button></div>)}</div></div>
}
export function WorkspaceOutput({run,events,open,onClose}:{run?:RunSummary;events:RunEvent[];open:boolean;onClose:()=>void}) {
  const [tab,setTab]=useState<'output'|'verification'|'problems'>('output')
  if(!open)return null
  return <section className="ide-output expanded" aria-label="任务输出面板"><header><button className="quiet-button" aria-label="收起输出面板" onClick={onClose}><PanelBottomClose size={14}/></button><div role="tablist" aria-label="输出分类">{([['output','输出'],['verification','验证'],['problems','问题']] as const).map(([id,label])=><button role="tab" key={id} aria-selected={open&&tab===id} onClick={()=>setTab(id)}>{label}</button>)}</div><span title={run?.title}>{run?`${run.title} · ${runStatusLabel(run)}`:'未选择任务'}</span></header>{open&&<div className="ide-output-content" role="region" aria-label={tab==='output'?'任务运行输出':tab==='verification'?'任务验证摘要':'任务审核问题'}>{!run?<p>从任务侧栏选择一项任务，查看其输出和证据。</p>:tab==='output'?events.length?<pre>{events.slice(-200).map(event=>`[${event.at}] [${event.phase}] ${event.message}`).join('\n')}</pre>:<p>此任务暂无输出。</p>:tab==='verification'?<><b>独立验证 · {run.verification?.status??'尚未运行'}</b><p>{run.verification?`${run.verification.checks.length} 项检查 · ${run.verification.completedAt}`:'实现完成后运行验证；完整证据位于任务的验证页。'}</p></>:run.reviewDecision?.findings.length?<ul>{run.reviewDecision.findings.map((finding,i)=><li key={i}><b>{finding.severity} · {finding.title}</b><p>{finding.requiredChange}</p></li>)}</ul>:<p>{run.reviewDecision?'审核未报告问题。':'尚无审核结论。'}</p>}</div>}</section>
}
