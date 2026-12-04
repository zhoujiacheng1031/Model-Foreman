import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Check, ChevronRight, FileInput, FolderOpen, LoaderCircle, Plug, RefreshCw, Search, X } from 'lucide-react'
import type { HistoryImportPlan, HistoryImportPreview, HistoryImportResult, HistoryImportSession, HistoryProvider } from '../../shared/connector-import'
import { historyProviderLabels } from '../../shared/connector-import'
import { ExecutorLogo } from './executor-picker'
import { cycleDialogFocus } from './dialog-focus'
import './connector-page.css'

export function ConnectorPage({children,dirty,onClose,onImported,onOpenConversation,workspace,error}: {error?:string;children:ReactNode;dirty:boolean;onClose:()=>void;onImported:(result:HistoryImportResult)=>void;onOpenConversation:(item:{id:string;workspace:string})=>void;workspace:string}){
  const [tab,setTab]=useState<'manage'|'import'>('manage'),[confirm,setConfirm]=useState(false)
  const main=useRef<HTMLElement>(null),heading=useRef<HTMLHeadingElement>(null),confirmRef=useRef<HTMLDivElement>(null)
  useEffect(()=>{heading.current?.focus()},[])
  useEffect(()=>{if(main.current)main.current.scrollTop=0},[tab])
  useEffect(()=>{if(confirm)confirmRef.current?.querySelector<HTMLButtonElement>('button')?.focus()},[confirm])
  const close=()=>dirty?setConfirm(true):onClose()
  return <div className="connector-page task-workspace-shell command-workspace-shell" data-page="connectors">
    <header className="cp-titlebar"><div><Plug size={17}/><h1 ref={heading} tabIndex={-1}>连接器</h1><ChevronRight size={13}/><span>{tab==='manage'?'本机客户端':'导入历史'}</span></div><button className="quiet-button" onClick={close} aria-label="返回工作区"><ArrowLeft size={15}/>返回工作区</button></header>
    <div className="cp-layout"><aside className="cp-sidebar" aria-label="连接器页面导航"><span>连接管理</span><nav><button aria-current={tab==='manage'?'page':undefined} onClick={()=>setTab('manage')}><Plug size={17}/><span>本机客户端<small>账号、模型与运行配置</small></span></button><button aria-current={tab==='import'?'page':undefined} onClick={()=>setTab('import')}><FileInput size={17}/><span>导入历史<small>从客户端迁入项目与会话</small></span></button></nav><div className="cp-sidebar-note"><b>本机 · 所有项目</b><p>账号由原生客户端管理。导入前可预览，不修改原始记录。</p></div></aside>
      <main ref={main} className="cp-main app-settings-page" aria-label={tab==='manage'?'独立连接器页面':'导入客户端历史'}><div className="cp-content settings-content">{error&&<p className="ci-error" role="alert">{error}</p>}<div hidden={tab!=='manage'}>{children}</div><div hidden={tab!=='import'}><ConnectorHistoryPanel runtimeDirty={dirty} workspace={workspace} onImported={onImported} onOpenConversation={onOpenConversation}/></div></div></main>
    </div>
    {confirm&&<div className="cp-confirm-backdrop"><div ref={confirmRef} className="cp-confirm" role="dialog" aria-modal="true" aria-labelledby="cp-confirm-title" onKeyDown={event=>{cycleDialogFocus(event);if(event.key==='Escape')setConfirm(false)}}><h2 id="cp-confirm-title">放弃尚未保存的运行配置？</h2><p>路径和环境变量尚未应用。可以返回保存，或放弃这些编辑后退出连接器页面。</p><footer><button className="quiet-button" onClick={()=>setConfirm(false)}>继续编辑</button><button className="primary" onClick={onClose}>放弃并返回</button></footer></div></div>}
  </div>
}

function ConnectorHistoryPanel({workspace,onImported,onOpenConversation,runtimeDirty}:{runtimeDirty:boolean;workspace:string;onImported:(result:HistoryImportResult)=>void;onOpenConversation:(item:{id:string;workspace:string})=>void}){
  const [sources,setSources]=useState<HistoryProvider[]>(['codex','claude','pi']),[plan,setPlan]=useState<HistoryImportPlan|null>(null),[selected,setSelected]=useState<string[]>([]),[query,setQuery]=useState(''),[destination,setDestination]=useState<'original'|'current'>('original')
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[preview,setPreview]=useState<HistoryImportPreview|null>(null),[result,setResult]=useState<HistoryImportResult|null>(null)
  const alive=useRef(true),request=useRef(0),previewOpener=useRef<HTMLElement|null>(null),previewRef=useRef<HTMLElement>(null)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;request.current++}},[])
  useEffect(()=>{if(!preview)return;previewRef.current?.querySelector<HTMLButtonElement>('button')?.focus();return()=>previewOpener.current?.focus()},[preview])
  const perform=async(name:string,operation:()=>Promise<void>)=>{setBusy(name);setError('');try{await operation()}catch(value){if(alive.current)setError(value instanceof Error?value.message.replace(/^Error invoking remote method '[^']+': Error:\s*/,'').slice(0,400):'操作未完成，请重试。')}finally{if(alive.current)setBusy('')}}
  const scan=(files=false)=>perform('scan',async()=>{
    const id=++request.current,value=files?await window.foreman.chooseConnectorHistoryFiles():await window.foreman.scanConnectorHistory(sources)
    if(!alive.current||id!==request.current||!value)return
    setPlan(value);setSelected([]);setResult(null);setPreview(null)
  })
  const canSelect=(session:HistoryImportSession)=>!session.alreadyImported&&(destination==='current'||session.workspaceAvailable)
  const rows=(plan?.sessions??[]).filter(session=>`${session.title} ${session.workspace} ${historyProviderLabels[session.provider]}`.toLowerCase().includes(query.toLowerCase()))
  const groups=[...new Set(rows.map(session=>session.workspace))]
  const toggle=(ids:string[])=>setSelected(current=>ids.every(id=>current.includes(id))?current.filter(id=>!ids.includes(id)):[...new Set([...current,...ids])])
  const show=(id:string)=>perform('preview',async()=>{previewOpener.current=document.activeElement instanceof HTMLElement?document.activeElement:null;const current=++request.current,value=await window.foreman.previewConnectorHistory(plan!.token,id);if(alive.current&&request.current===current)setPreview(value)})
  const commit=()=>perform('import',async()=>{const value=await window.foreman.importConnectorHistory({token:plan!.token,sessionIds:selected,destination});onImported(value);if(!alive.current)return;setResult(value);setSelected(value.failed.map(item=>item.id));setPlan(current=>current?{...current,sessions:current.sessions.map(session=>selected.includes(session.id)&&!value.failed.some(item=>item.id===session.id)?{...session,alreadyImported:true}:session)}:null)})
  const eligible=rows.filter(canSelect).map(session=>session.id)
  return <section className="ci-view" aria-label="客户端历史导入" aria-busy={!!busy}>
    <header className="ci-heading"><div><span className="cc-kicker"><FileInput size={14}/>迁入本地历史</span><h2>导入项目与会话</h2><p>从已有客户端中选择公开对话，带入项目列表，随时查看或继续讨论。</p></div><button className="quiet-button" disabled={!!busy} onClick={()=>void scan(true)}><FileInput size={15}/>选择历史文件</button></header>
    <div className={`ci-source-card${plan?' compact':''}`}><div><h3>历史来源</h3><p>读取本机 Codex、Claude Code、Pi 的 JSONL 会话，不读取账号密钥。</p></div><div className="ci-sources">{(['codex','claude','pi'] as HistoryProvider[]).map(provider=><label key={provider}><input type="checkbox" checked={sources.includes(provider)} disabled={!!busy} onChange={()=>{setSources(current=>current.includes(provider)?current.filter(value=>value!==provider):[...current,provider]);setPlan(null);setSelected([]);setResult(null)}}/>{provider!=='pi'&&<ExecutorLogo kind={provider}/>}<span>{historyProviderLabels[provider]}</span></label>)}</div><button className="primary" disabled={!!busy||runtimeDirty||!sources.length} onClick={()=>void scan()}>{busy==='scan'?<LoaderCircle size={15} className="spin"/>:<RefreshCw size={15}/>} {busy==='scan'?'正在扫描本地历史…':plan?'重新扫描':'扫描本地历史'}</button></div>
    {runtimeDirty&&<p className="ci-warning">运行配置尚未保存，请先保存路径和账号目录，再扫描本地历史。</p>}
    {error&&<p className="ci-error" role="alert">{error}</p>}
    {plan&&<>
      {plan.warnings.map((warning,index)=><p className="ci-warning" key={index}>{warning}</p>)}
      <div className="ci-selection"><label className="cc-search"><Search size={15}/><input type="search" aria-label="搜索可导入会话" placeholder="搜索项目或会话…" value={query} onChange={event=>setQuery(event.target.value)}/></label><span>{plan.sessions.length} 个会话 · 已选 {selected.length}</span><button className="quiet-button" disabled={!!busy||!eligible.length} onClick={()=>toggle(eligible)}>{eligible.length&&eligible.every(id=>selected.includes(id))?'取消选择可见项':'选择可见项'}</button></div>
      <div className="ci-destination"><label><span>导入位置</span><select aria-label="历史导入位置" disabled={!!busy} value={destination} onChange={event=>{setDestination(event.target.value as typeof destination);setSelected([])}}><option value="original">按原项目分组</option><option value="current">全部导入当前项目</option></select></label><p>{destination==='current'?workspace:'原项目目录需存在；离线项目也可选择导入当前项目。'}</p></div>
      {!rows.length?<div className="ci-empty"><FileInput size={28}/><h3>{plan.sessions.length?'没有匹配的会话':'尚未找到可导入的会话'}</h3><p>可以调整来源重新扫描，或选择客户端导出的 JSONL 历史文件。</p></div>:groups.map(group=>{
        const sessions=rows.filter(session=>session.workspace===group),ids=sessions.filter(canSelect).map(session=>session.id)
        return <section className="ci-project" aria-label={`导入项目 ${group||'未记录项目'}`} key={group}><header><label><input type="checkbox" aria-label={`选择项目 ${group||'未记录项目'}`} checked={!!ids.length&&ids.every(id=>selected.includes(id))} disabled={!!busy||!ids.length} onChange={()=>toggle(ids)}/><FolderOpen size={17}/><span><b>{group.split(/[\\/]/).filter(Boolean).at(-1)||'未记录项目'}</b><small>{group||'可导入当前项目'}</small></span></label><small>{sessions.length} 个会话</small></header>{sessions.map(session=><div className="ci-session" key={session.id}><label><input type="checkbox" aria-label={`导入 ${session.title}`} checked={selected.includes(session.id)} disabled={!!busy||!canSelect(session)} onChange={()=>toggle([session.id])}/><span><b>{session.title}</b><small>{historyProviderLabels[session.provider]} · {session.messageCount} 条消息 · {new Date(session.updatedAt).toLocaleDateString('zh-CN')}</small></span></label>{session.alreadyImported?<span className="cc-badge ready"><Check size={12}/>已导入</span>:!session.workspaceAvailable&&destination==='original'?<span className="cc-badge attention">目录不可用</span>:null}<button className="quiet-button" disabled={!!busy} onClick={()=>void show(session.id)}>预览<ChevronRight size={14}/></button></div>)}</section>
      })}
      <footer className="ci-commit"><div><b>已选择 {selected.length} 个会话</b><p>重复记录自动跳过。只导入公开文本，不恢复工具调用、旧任务或原生登录凭据。</p></div><button className="primary" disabled={!!busy||!selected.length} onClick={()=>void commit()}>{busy==='import'?<LoaderCircle size={15} className="spin"/>:<FileInput size={15}/>} {busy==='import'?'正在导入…':`导入所选 ${selected.length} 个会话`}</button></footer>
    </>}
    {result&&<section className="ci-result" role="status"><h3>导入完成：新增 {result.imported.length}，跳过 {result.skipped}，失败 {result.failed.length}</h3>{result.imported.map(item=><button key={item.id} className="quiet-button" onClick={()=>onOpenConversation(item)}><FolderOpen size={14}/>{item.title}<ChevronRight size={14}/></button>)}{result.failed.map(item=><p className="ci-error" key={item.id}>{plan?.sessions.find(session=>session.id===item.id)?.title}：{item.message}</p>)}</section>}
    {!plan&&<div className="ci-empty"><FolderOpen size={30}/><h3>把已有工作带进来</h3><p>先扫描，逐个预览，再选择导入。原项目文件和客户端历史保持不变。</p></div>}
    {preview&&<div className="ci-preview-backdrop"><section ref={previewRef} className="ci-preview" role="dialog" aria-modal="true" aria-labelledby="ci-preview-title" onKeyDown={event=>{cycleDialogFocus(event);if(event.key==='Escape')setPreview(null)}}><header><div><h3 id="ci-preview-title">{preview.session.title}</h3><p>{historyProviderLabels[preview.session.provider]} · {preview.session.messageCount} 条公开消息</p></div><button className="quiet-button" aria-label="关闭历史预览" onClick={()=>setPreview(null)}><X size={17}/></button></header><div className="ci-preview-messages">{preview.previewTruncated&&<p className="ci-warning">此处展示开头和结尾各 6 条消息；导入时会保存完整的公开文本。</p>}{preview.messages.map((message,index)=><article key={index}><b>{message.role==='user'?'用户':'助手'}</b><pre>{message.text}</pre></article>)}</div><footer><button className="primary" onClick={()=>setPreview(null)}>完成预览</button></footer></section></div>}
  </section>
}
