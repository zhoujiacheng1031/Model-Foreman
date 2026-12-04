import type { ReactNode } from 'react'
import { FileCode2, GitBranch, ArrowLeft } from 'lucide-react'
import type { RunSummary } from '../../shared/contracts'
import type { WorkspaceFileRequest } from '../../shared/workspace-files'
import { EditorTabs, SourceControlEditor, WorkspaceFileEditor, WorkspaceFileTree, type EditorTab } from './ide-workspace'

export function ProjectWorkspace({workspace,branch,runs,scopeRunId,onScope,mode,onOpenTask,activeFile,onOpenFile,tabs,onSelectTab,onCloseTab,repositoryActivity}:{
  workspace:string;branch:string;runs:RunSummary[];scopeRunId:string;onScope:(id:string)=>void
  mode:'files'|'changes';onOpenTask:(id:string)=>void
  activeFile?:WorkspaceFileRequest;onOpenFile:(input:WorkspaceFileRequest)=>void
  tabs:EditorTab[];onSelectTab:(id:string)=>void;onCloseTab:(id:string)=>void;repositoryActivity:ReactNode
}) {
  const worktrees=runs.filter(run=>run.workspace===workspace&&run.executionWorkspace&&(run.resolution??'open')==='open')
  const scope=worktrees.find(run=>run.id===scopeRunId)
  const unavailable=!!scopeRunId&&!scope
  const scopedFile=activeFile&&(activeFile.runId??'')===(scope?.id??'')?activeFile:undefined
  const scopedTabs=tabs.filter(tab=>tab.kind==='file'&&tab.id.startsWith(`file:${scope?.id??'source'}:`))
  return <div className={`page workspace-browser workspace-page${mode==='files'&&!unavailable?' split-workspace-page':''}`}>
    <header className="page-command-bar"><div><span><small>{workspace.split(/[\\/]/).filter(Boolean).at(-1)} / 查看与核对</small><h1>{mode==='files'?'文件':'变更'}</h1><p>{mode==='files'?'查阅文件内容，并保留当前任务上下文。':'检查改动和证据，并保留当前任务上下文。'}</p></span></div>{scope&&<button className="quiet-button" onClick={()=>onOpenTask(scope.id)}><ArrowLeft size={15}/>返回任务</button>}</header>
    <div className="workspace-browser-toolbar"><label><span>查看范围</span><select aria-label="浏览工作区" value={scopeRunId} onChange={event=>onScope(event.target.value)}>{unavailable&&<option value={scopeRunId}>原任务工作区已不可用</option>}<option value="">源项目 · {branch||'当前目录'}</option>{worktrees.map(run=><option key={run.id} value={run.id}>任务 · {run.title} · {run.branch}</option>)}</select></label></div>
    <div className="workspace-scope-note" role="status"><GitBranch size={14}/><b>{unavailable?'原任务工作区不可用':scope?'任务独立工作区':'源项目'}</b><span>{unavailable?'请显式选择源项目或其他任务工作区。':scope?`${scope.title} · ${scope.branch}`:`${branch||'未连接 Git'} · ${mode==='files'?'文件只读预览':'本地改动与检查'}`}</span></div>
    {unavailable?<div className="workspace-preview-empty"><h2>任务工作区已关闭或移除</h2><p>为避免误看源项目，当前没有切换范围。请在上方选择要查看的工作区。</p></div>:mode==='files'?<div className="workspace-file-layout"><aside className="workspace-file-list" aria-label="当前工作区文件" tabIndex={0}><WorkspaceFileTree workspace={workspace} runId={scope?.id} onOpen={onOpenFile}/></aside><section className="workspace-file-preview" aria-label="文件预览"><EditorTabs tabs={scopedTabs} active={scopedFile?`file:${scopedFile.runId??'source'}:${scopedFile.path}`:''} onSelect={onSelectTab} onClose={onCloseTab}/>{scopedFile?<WorkspaceFileEditor key={`${workspace}:${scopedFile.runId}:${scopedFile.path}`} input={scopedFile}/>:<div className="workspace-preview-empty"><FileCode2 size={32}/><h2>选择一个文件</h2><p>从左侧文件列表打开内容。这里提供只读预览，任务的修改和交付在所属任务中完成。</p>{scope&&<button className="quiet-button" onClick={()=>onOpenTask(scope.id)}>打开所属任务</button>}</div>}</section></div>:<SourceControlEditor embedded workspace={workspace} run={scope} onOpenTask={onOpenTask} repositoryActivity={repositoryActivity}/>}
  </div>
}
