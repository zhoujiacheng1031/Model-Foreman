import { useEffect, useState } from 'react'
import { ArrowLeft, Brain, Check, ChevronRight, RefreshCw, Search, Trash2, X } from 'lucide-react'
import type { MemoryCurationInput, MemoryEntry, MemoryProviderHealth, RunSummary } from '../../shared/contracts'
import { memoryKindLabel, memoryStatusLabel } from './memory-labels'
import { useReadingPane } from './reading-pane'
import { ActionMenu } from './action-menu'
import { MemoryApprovalDialog, MemoryCurationDialog, needsMemoryCuration } from './memory-curation'

export function curatedSourceIds(entries:MemoryEntry[]) {
  return new Set(entries.flatMap(entry=>entry.sourceRef?.startsWith('curated:')?entry.sourceRef.slice(8).split(','):[]))
}
export function knowledgeMatches(entry:MemoryEntry,filter:string) {
  return filter==='all'||(filter==='stale'?['needs_revalidation','expired'].includes(entry.status):filter==='archived'?['rejected','superseded'].includes(entry.status):entry.status===filter)
}
export function sameCurationSource(a:MemoryEntry,b:MemoryEntry) {
  return a.workspace===b.workspace&&a.sourceRunId===b.sourceRunId&&a.sourceCommit===b.sourceCommit
}

const filters=[['approved','已启用'],['candidate','待审核'],['stale','需复验'],['archived','已归档'],['all','全部']] as const
const projectName=(path:string)=>path.split(/[\\/]/).filter(Boolean).at(-1)||path

export function ProjectKnowledge({entries,runs,workspace,health,busy,status,onStatus,onRefresh,onDecide,onCurate,onForget,onOpenRun}:{
  entries:MemoryEntry[];runs:RunSummary[];workspace:string;health?:MemoryProviderHealth;busy?:string;status:string;onStatus:(status:string)=>void;onRefresh:()=>void
  onDecide:(id:string,decision:'approve'|'reject')=>Promise<boolean>;onCurate:(input:MemoryCurationInput)=>Promise<boolean>;onForget:(id:string)=>void;onOpenRun:(id:string)=>void
}) {
  const [query,setQuery]=useState(''),[selectedId,setSelectedId]=useState(''),[chosen,setChosen]=useState<string[]>([])
  const [curating,setCurating]=useState<MemoryEntry[]|null>(null),[preview,setPreview]=useState<MemoryEntry|null>(null)
  const projectEntries=entries.filter(entry=>entry.workspace===workspace)
  const visible=projectEntries.filter(entry=>knowledgeMatches(entry,status)&&`${entry.title}\n${entry.content}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const selected=visible.find(entry=>entry.id===selectedId)??visible[0]
  const reading = useReadingPane(selected?.id)
  useEffect(()=>{setSelectedId('');setChosen([]);setQuery('');reading.showList()},[workspace])
  const selectedCandidates=projectEntries.filter(entry=>entry.status==='candidate'&&chosen.includes(entry.id))
  const curated=curatedSourceIds(projectEntries)
  const label=(entry:MemoryEntry)=>curated.has(entry.id)?'已整理归档':entry.status==='approved'?'已启用':memoryStatusLabel(entry.status)
  const source=selected?.sourceRunId?runs.find(run=>run.id===selected.sourceRunId):undefined
  return <div className="page knowledge-page workspace-page split-workspace-page">
    <header className="page-command-bar"><div><span><small>{projectName(workspace)} / 长期上下文</small><h1>项目知识</h1><p>保存适用条件明确、经过审核的经验，供后续任务参考。</p></span></div><button className="quiet-button" onClick={onRefresh}><RefreshCw size={15}/>刷新知识</button></header>
    <div className="workspace-page-content">
      <div className="knowledge-filters" role="group" aria-label="知识状态筛选">{filters.map(([id,title])=><button key={id} aria-pressed={status===id} onClick={()=>{onStatus(id);setChosen([]);reading.showList()}}>{title}<span>{projectEntries.filter(entry=>knowledgeMatches(entry,id)).length}</span></button>)}</div>
      <label className="knowledge-search"><Search size={17}/><input type="search" aria-label="搜索项目知识" placeholder="搜索知识标题或内容…" value={query} onChange={event=>{setQuery(event.target.value);reading.showList()}}/></label>
      {!!selectedCandidates.length&&<div className="knowledge-selection"><span>已选 {selectedCandidates.length} 条 · 同一任务与提交的候选可合并</span><button className="quiet-button" onClick={()=>setChosen([])}>取消选择</button><button className="primary" disabled={!!busy} onClick={()=>setCurating(selectedCandidates)}>整理选中候选</button></div>}
      {!visible.length?<div className="memory-empty"><Brain size={30}/><b>{query.trim()?'没有匹配的知识':status==='approved'?'还没有已启用的知识':'没有匹配的知识'}</b><span>{query.trim()?'尝试其他关键词，或清空搜索查看当前分类的知识。':'任务交付后生成待审核候选。核对内容与适用范围，再批准用于后续任务。'}</span>{projectEntries.some(entry=>entry.status==='candidate')&&status!=='candidate'&&<button className="primary" onClick={()=>onStatus('candidate')}>查看待审核候选</button>}</div>:<div className="knowledge-layout" data-detail-open={reading.detailOpen}>
        <section key={`${workspace}:${status}:${query.trim()}`} className="knowledge-list" ref={reading.listRef} aria-label="项目知识列表" tabIndex={0}>{visible.map(entry=><div className="knowledge-list-row" key={entry.id}>{entry.status==='candidate'&&<input type="checkbox" aria-label={`选择候选 ${entry.title}`} checked={chosen.includes(entry.id)} disabled={!!selectedCandidates[0]&&!sameCurationSource(entry,selectedCandidates[0])} onChange={event=>setChosen(old=>event.target.checked?[...old,entry.id]:old.filter(id=>id!==entry.id))}/>}<button aria-current={selected?.id===entry.id?'true':undefined} onClick={()=>{setSelectedId(entry.id);reading.openDetail()}}><small>{label(entry)} · {memoryKindLabel(entry.kind)}</small><b>{entry.title}</b><span>{entry.content}</span></button></div>)}</section>
        {selected&&<section key={selected.id} className="knowledge-detail" ref={reading.detailRef} aria-label="知识详情" tabIndex={0}><button className="quiet-button reading-pane-back" ref={reading.backRef} onClick={reading.backToList}><ArrowLeft size={15}/>返回知识列表</button><div className="knowledge-detail-heading"><span className={`memory-status ${selected.status}`}>{label(selected)}</span><small>{memoryKindLabel(selected.kind)}</small></div><h2>{selected.title}</h2><p className="knowledge-content">{selected.content}</p>
          <div className="knowledge-provenance"><span>来源任务</span>{source?<button className="quiet-button" onClick={()=>onOpenRun(source.id)}>{source.title}<ChevronRight size={14}/></button>:<b>{selected.sourceRunId?'原任务已删除，来源记录保留':'手动或外部记录'}</b>}</div>
          {selected.status==='candidate'&&<p className="knowledge-review-note">{needsMemoryCuration(selected)?'这条候选需要先补全适用范围；整理后会生成新的待审候选。':'请核对可复用内容与适用范围，批准后在本项目中启用。'}</p>}
          <div className="memory-actions knowledge-actions">{selected.status==='candidate'&&<><button className="primary" disabled={!!busy} onClick={()=>needsMemoryCuration(selected)?setCurating([selected]):setPreview(selected)}><Check size={14}/>{needsMemoryCuration(selected)?'整理候选':'预览并批准'}</button><button className="quiet-button" disabled={!!busy} onClick={()=>void onDecide(selected.id,'reject')}><X size={14}/>拒绝候选</button></>}<ActionMenu className="knowledge-more" title="更多操作" label={`更多知识操作 ${selected.title}`}><button className="danger-button" disabled={!!busy} onClick={()=>onForget(selected.id)}><Trash2 size={14}/>删除知识</button></ActionMenu></div>
          <details className="knowledge-source-details"><summary>来源与使用记录</summary><dl><dt>来源提交</dt><dd>{selected.sourceCommit??'手动记录'}</dd><dt>关联文件</dt><dd>{selected.sourceFiles.join('、')||'无文件绑定'}</dd><dt>置信度 / 召回</dt><dd>{Math.round(selected.confidence*100)}% / {selected.usageCount} 次</dd><dt>更新时间</dt><dd>{new Date(selected.updatedAt).toLocaleString('zh-CN')}</dd></dl></details>
        </section>}
      </div>}
      <details className="knowledge-diagnostics"><summary>存储与诊断</summary><p role="status">{health?.message??'正在检测存储状态…'}</p></details>
    </div>
    {curating&&<MemoryCurationDialog entries={curating} busy={busy} onClose={()=>setCurating(null)} onSave={onCurate}/>}
    {preview&&<MemoryApprovalDialog entry={preview} busy={busy} onClose={()=>setPreview(null)} onApprove={()=>onDecide(preview.id,'approve')}/>}
  </div>
}
