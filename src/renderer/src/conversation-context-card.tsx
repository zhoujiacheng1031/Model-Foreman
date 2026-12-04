import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, File, FileImage, FileText, GitBranch, Link2, LoaderCircle, Plus, RefreshCw, Workflow, X } from 'lucide-react'
import type { RepositoryInspection, RunSummary, WorkspaceInspection } from '../../shared/contracts'
import type { ConversationDetail, ConversationSourcePreview } from '../../shared/conversations'
import { DiffPanel } from './diff-view'
import { cycleDialogFocus } from './dialog-focus'
import { runStatusLabel } from './run-presentation'
import { ConversationActivitiesPanel } from './conversation-activities'

const projectName=(path:string)=>path.split(/[\\/]/).filter(Boolean).at(-1)||path
const errorText=(value:unknown)=>(value instanceof Error?value.message:String(value)).replace(/^Error invoking remote method '[^']+': Error:\s*/i,'')
function SourceIcon({kind}:{kind:string}){return kind==='image'?<FileImage size={17}/>:kind==='text'?<FileText size={17}/>:<File size={17}/>}

type ContextGroup='changes'|'sources'|'tasks'|'collaboration'
export function ConversationContextCard({workspace,repository,detail,active,busy,sourceError,onAdd,onRemove,onOpenRun,onOpenGoal,activityRefreshKey,onActivitiesChanged}:{workspace:string;repository:RepositoryInspection;detail:ConversationDetail|null;active:boolean;busy:boolean;sourceError:string;onAdd:()=>void;onRemove:(id:string)=>void;onOpenRun:(id:string)=>void;onOpenGoal:(id:string)=>void;activityRefreshKey:string;onActivitiesChanged:()=>void}){
  const candidates=(detail?.runs??[]).filter(run=>run.executionWorkspace&&(run.resolution??'open')==='open')
  const [target,setTarget]=useState('source'),[opened,setOpened]=useState<ContextGroup|null>(null)
  const [snapshot,setSnapshot]=useState<{key:string;inspection:WorkspaceInspection|null;loading:boolean;error:string;at?:string}>({key:'',inspection:null,loading:false,error:''})
  const [preview,setPreview]=useState<ConversationSourcePreview|null>(null),[previewError,setPreviewError]=useState(''),[previewing,setPreviewing]=useState('')
  const [refreshKey,setRefreshKey]=useState(0)
  const dialog=useRef<HTMLDialogElement>(null),version=useRef(0),previewVersion=useRef(0)
  const run=candidates.find(run=>run.id===target),effective=run?.id??'source',branch=run?.branch??repository.branch??'未连接分支'
  const key=`${workspace}:${effective}`,revision=run?.updatedAt??`${repository.fullHead}:${repository.branch}`
  useEffect(()=>{if(target!=='source'&&!candidates.some(run=>run.id===target))setTarget('source')},[target,candidates.map(run=>run.id).join('|')])
  useEffect(()=>{
    if(!active)return
    let disposed=false,reading=false;const current=++version.current
    const load=async()=>{
      if(reading)return;reading=true
      setSnapshot(old=>({key,inspection:old.key===key?old.inspection:null,loading:true,error:'',at:old.key===key?old.at:undefined}))
      try{
        if(effective==='source'&&!repository.connected)throw Error(repository.message||'连接 Git 项目后查看变更')
        const inspection=run?await window.foreman.inspectRun(run.id):await window.foreman.inspectRepositoryChanges(workspace)
        if(!disposed&&version.current===current)setSnapshot({key,inspection,loading:false,error:'',at:new Date().toLocaleTimeString('zh-CN')})
      }catch(error){if(!disposed&&version.current===current)setSnapshot(old=>({...old,key,loading:false,error:errorText(error)}))}
      finally{reading=false}
    }
    void load();const timer=setInterval(()=>void load(),6000)
    return()=>{disposed=true;clearInterval(timer);version.current++}
  },[workspace,effective,revision,active,refreshKey,repository.connected])
  useEffect(()=>{if(!active)setOpened(null)},[active])
  useEffect(()=>{if(opened)dialog.current?.showModal();else dialog.current?.close()},[opened])
  useEffect(()=>{setOpened(null);setPreview(null);setPreviewError('');previewVersion.current++},[detail?.conversation.id,workspace])
  useEffect(()=>()=>{previewVersion.current++},[])
  const inspection=snapshot.key===key?snapshot.inspection:null,sources=detail?.conversation.sources??[],tasks=detail?.runs??[]
  const collaborationAvailable=!!detail&&!!window.foreman.getConversationActivities&&!!window.foreman.commandConversationActivity
  const show=(tab:ContextGroup)=>{setOpened(tab);if(tab!=='sources'){previewVersion.current++;setPreview(null);setPreviewError('');setPreviewing('')}}
  const readSource=async(id:string)=>{
    if(!detail)return
    show('sources');setPreview(null);setPreviewError('');setPreviewing(id);const current=++previewVersion.current
    try{const value=await window.foreman.previewConversationSource(detail.conversation.id,id);if(current===previewVersion.current)setPreview(value)}catch(error){if(current===previewVersion.current)setPreviewError(errorText(error))}finally{if(current===previewVersion.current)setPreviewing('')}
  }
  const scopeSelector=<label className="context-workspace-selector"><span>变更范围</span><select aria-label="摘要变更范围" value={effective} onChange={event=>setTarget(event.target.value)}><option value="source">源项目 · {repository.branch??'未连接'}</option>{candidates.map(run=><option key={run.id} value={run.id}>{run.title} · {run.branch}</option>)}</select></label>
  return <aside className="conversation-context" aria-label="上下文摘要">
    <section className="context-summary-card">
      <div className="context-section-title"><h2>更改</h2><button className="context-icon-button" aria-label="刷新更改摘要" title="刷新更改摘要" disabled={snapshot.loading} onClick={()=>setRefreshKey(old=>old+1)}><RefreshCw size={14} className={snapshot.loading?'spin':''}/></button></div>
      <button className="context-change-row" onClick={()=>show('changes')} aria-label="查看完整文件变更"><GitBranch size={18}/><span title={`${projectName(workspace)} · ${branch}`}>{projectName(workspace)} · {branch}</span>{inspection?<strong><i>+{inspection.additions.toLocaleString()}</i><em>−{inspection.deletions.toLocaleString()}</em></strong>:snapshot.loading?<LoaderCircle className="spin" size={16}/>:<small>待读取</small>}</button>
      <small className="context-change-scope">{run?'任务工作区':'源项目'}{inspection?` · ${inspection.filesChanged} 个文件`:''}{snapshot.error&&inspection?' · 上次快照':''}</small>
      {snapshot.error&&<p className="context-read-error" role="status">{snapshot.error}</p>}
      <div className="context-section-title context-source-heading"><h2>来源{sources.length>0&&<small>{sources.length}</small>}</h2><button className="context-icon-button" aria-label="添加对话来源" title="添加文件或图片来源" disabled={busy} onClick={onAdd}><Plus size={19}/></button></div>
      {sourceError&&<p className="context-read-error" role="alert">{sourceError}</p>}
      <div className="context-source-list">{sources.slice(0,3).map(source=><button className="context-source-row" key={source.id} title={source.name} onClick={()=>void readSource(source.id)}><SourceIcon kind={source.kind}/><span>{source.name}</span></button>)}{!sources.length&&<p>添加文件、截图或参考资料</p>}{sources.length>3&&<button className="context-more-sources" onClick={()=>show('sources')}>还有 {sources.length-3} 个来源<ChevronRight size={13}/></button>}</div>
      {!!tasks.length&&<div className="context-task-overview"><button onClick={()=>show('tasks')}><span>任务与验收</span><small>{tasks.length} 项</small><ChevronRight size={14}/></button><p>{runStatusLabel(tasks.at(-1)!)}</p></div>}
      {collaborationAvailable&&<button className="context-collaboration-overview" onClick={()=>show('collaboration')}><Workflow size={17}/><span><b>项目协作</b><small>目标、任务关联与 PR／CI</small></span><ChevronRight size={14}/></button>}
      <button className="context-view-all" onClick={()=>show('changes')}><Link2 size={16}/>查看全部</button>
    </section>
    <dialog ref={dialog} className="conversation-context-dialog" aria-label="完整上下文摘要" onKeyDown={cycleDialogFocus} onCancel={event=>{event.preventDefault();setOpened(null)}} onClick={event=>{if(event.target===event.currentTarget)setOpened(null)}}>
      <header><div><b>上下文摘要</b><small>{projectName(workspace)} · {branch}</small></div><button className="quiet-button" autoFocus aria-label="关闭上下文摘要" onClick={()=>setOpened(null)}><X size={18}/></button></header>
      <nav aria-label="摘要分组">{([['changes','更改'],['sources','来源'],['tasks','任务与验收']]as const).map(([tab,label])=><button key={tab} aria-current={opened===tab?'page':undefined} onClick={()=>show(tab)}>{label}<small>{tab==='changes'?inspection?.filesChanged??'—':tab==='sources'?sources.length:tasks.length}</small></button>)}{collaborationAvailable&&<button aria-current={opened==='collaboration'?'page':undefined} onClick={()=>show('collaboration')}>项目协作</button>}</nav>
      <div className="context-detail-body">
        {opened==='changes'&&<>{scopeSelector}{snapshot.error&&<p role="status">{snapshot.error}</p>}{inspection?.truncated&&<p className="context-detail-note">差异内容较长，已截断显示；文件清单与统计保留完整。</p>}{inspection?.files&&<div className="context-file-inventory" aria-label="完整变更文件清单">{inspection.files.map(file=><div key={file.path}><FileText size={14}/><span title={file.path}>{file.path}</span>{file.binary?<small>二进制</small>:<strong><i>+{file.additions}</i><em>−{file.deletions}</em></strong>}</div>)}</div>}<DiffPanel inspection={inspection} loading={snapshot.loading&&!inspection}/>{snapshot.at&&<small>最近读取：{snapshot.at}</small>}</>}
        {opened==='sources'&&<><div className="context-sources-toolbar"><p>来源按对话保存。文本节选与快照路径会提供给主助手；图片和其他格式需所选客户端实际读取。</p><button className="quiet-button" disabled={busy} onClick={onAdd}><Plus size={15}/>添加来源</button></div>{sourceError&&<p role="alert">{sourceError}</p>}<div className="context-all-sources">{sources.map(source=><article key={source.id}><button onClick={()=>void readSource(source.id)}><SourceIcon kind={source.kind}/><span><b>{source.name}</b><small>{source.kind==='image'?'图片':source.kind==='text'?'文本':'文件'} · {Math.max(1,Math.round(source.bytes/1024))} KB</small></span></button><button className="quiet-button" aria-label={`移除来源 ${source.name}`} disabled={busy} onClick={()=>{previewVersion.current++;setPreview(null);setPreviewError('');setPreviewing('');onRemove(source.id)}}><X size={14}/></button></article>)}</div>{!sources.length?<p>此对话还没有引用来源。</p>:<p className="context-detail-note">移除仅取消后续消息引用，已发送消息保留当时的来源快照。</p>}{previewing&&<p role="status"><LoaderCircle size={15} className="spin"/>正在读取来源快照…</p>}{previewError&&<p role="alert">{previewError}</p>}{preview&&<section className="context-source-preview" aria-label="来源预览"><h3>{preview.source.name}</h3>{preview.dataUrl?<img src={preview.dataUrl} alt={preview.source.name}/>:<pre>{preview.text}</pre>}{preview.truncated&&<p>预览仅显示前 128000 个字符；完整文件快照仍保留。</p>}</section>}</>}
        {opened==='tasks'&&<>{tasks.length?tasks.map(task=><TaskEvidence key={task.id} run={task} onOpen={()=>{setOpened(null);onOpenRun(task.id)}}/>):<p>当前对话还没有委派任务。</p>}</>}
        {opened==='collaboration'&&detail&&collaborationAvailable&&<ConversationActivitiesPanel key={detail.conversation.id} id={detail.conversation.id} refreshKey={activityRefreshKey} onChanged={onActivitiesChanged} onOpenGoal={id=>{setOpened(null);onOpenGoal(id)}} onOpenRun={id=>{setOpened(null);onOpenRun(id)}}/>}
      </div>
    </dialog>
  </aside>
}

function TaskEvidence({run,onOpen}:{run:RunSummary;onOpen:()=>void}){
  return <article className="context-task-evidence"><header><b>{run.title}</b><span>{runStatusLabel(run)}</span></header><p>{run.implementationReport?.summary??run.objective}</p>{run.branch&&<small><GitBranch size={13}/>{run.branch}</small>}<dl><div><dt>独立验证</dt><dd>{run.verification?({passed:'通过',failed:'失败',skipped:'跳过'})[run.verification.status]:'尚无证据'}</dd></div><div><dt>模型审核</dt><dd>{run.reviewDecision?({approved:'通过',changes_requested:'要求修改',blocked:'阻塞'})[run.reviewDecision.verdict]:'尚无结果'}</dd></div></dl>{run.verification?.checks.map((check,index)=><p className="context-check" key={index}>{check.passed?<Check size={13}/>:<X size={13}/>}<code>{check.command}</code></p>)}{run.reviewDecision&&<p>{run.reviewDecision.summary}</p>}<button className="quiet-button" onClick={onOpen}>查看任务、日志与交付<ChevronRight size={14}/></button></article>
}
