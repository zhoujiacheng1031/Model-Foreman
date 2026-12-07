import { useEffect, useRef, useState } from 'react'
import { Archive, ArchiveRestore, LoaderCircle, PencilLine, Pin, PinOff, RotateCcw, Search, Trash2, X } from 'lucide-react'
import type { Conversation, ConversationDetail, ConversationListScope, ConversationManagementCommand } from '../../shared/conversations'
import { ActionMenu } from './action-menu'
import { cycleDialogFocus } from './dialog-focus'
import './conversation-management.css'

export type ConversationMenuAction = 'rename' | 'pin' | 'archive' | 'delete'
const errorMessage=(value:unknown)=>(value instanceof Error?value.message:String(value)).replace(/^Error invoking remote method '[^']+': Error:\s*/i,'')
const projectName=(workspace:string)=>workspace.split(/[\\/]/).filter(Boolean).at(-1)||workspace

export function ConversationActions({conversation,disabled,onAction}:{conversation:Conversation;disabled?:boolean;onAction:(conversation:Conversation,action:ConversationMenuAction)=>void}) {
  const pinLabel = conversation.pinnedAt ? '取消置顶' : '置顶对话'
  const archiveLabel = conversation.archivedAt ? '恢复到对话列表' : '归档对话'
  return <ActionMenu compact contentClassName="conversation-actions-menu" label={`对话操作：${conversation.title}`}>
    <button type="button" title="重命名" aria-label="重命名" disabled={disabled} onClick={()=>onAction(conversation,'rename')}><PencilLine size={16}/></button>
    {!conversation.archivedAt&&<button type="button" title={pinLabel} aria-label={pinLabel} disabled={disabled} onClick={()=>onAction(conversation,'pin')}>{conversation.pinnedAt?<PinOff size={16}/>:<Pin size={16}/>}</button>}
    <button type="button" title={archiveLabel} aria-label={archiveLabel} disabled={disabled} onClick={()=>onAction(conversation,'archive')}>{conversation.archivedAt?<ArchiveRestore size={16}/>:<Archive size={16}/>}</button>
    <button type="button" className="danger-button" title="删除对话" aria-label="删除对话" disabled={disabled} onClick={()=>onAction(conversation,'delete')}><Trash2 size={16}/></button>
  </ActionMenu>
}

export function ConversationManagementDialog({conversation,action,onClose,onSubmit}:{conversation:Conversation;action:'rename'|'delete';onClose:()=>void;onSubmit:(command:ConversationManagementCommand)=>Promise<void>}) {
  const dialog=useRef<HTMLDialogElement>(null),field=useRef<HTMLInputElement>(null)
  const [title,setTitle]=useState(conversation.title),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [detail,setDetail]=useState<ConversationDetail|null>(null),[loading,setLoading]=useState(action==='delete')
  useEffect(()=>{dialog.current?.showModal();field.current?.select();return()=>dialog.current?.close()},[])
  useEffect(()=>{if(action!=='delete')return;let alive=true;void window.foreman.getConversation(conversation.id).then(value=>{if(alive)setDetail(value)}).catch(value=>{if(alive)setError(errorMessage(value))}).finally(()=>{if(alive)setLoading(false)});return()=>{alive=false}},[conversation.id,action])
  const submit=async()=>{
    if(busy||loading||action==='rename'&&!title.trim()||action==='delete'&&!detail)return
    setBusy(true);setError('')
    try{await onSubmit(action==='rename'?{type:'rename',title:title.trim()}:{type:'delete'});onClose()}
    catch(value){setError(errorMessage(value))}finally{setBusy(false)}
  }
  return <dialog ref={dialog} className="conversation-management-dialog" aria-label={action==='rename'?'重命名对话':'删除对话'} onKeyDown={cycleDialogFocus} onCancel={event=>{event.preventDefault();if(!busy)onClose()}}>
    <form onSubmit={event=>{event.preventDefault();void submit()}}>
      <header><h2>{action==='rename'?'重命名对话':'将对话移至回收站'}</h2><button type="button" className="quiet-button" aria-label="关闭对话管理" disabled={busy} onClick={onClose}><X size={17}/></button></header>
      <div className="conversation-management-body">{action==='rename'?<label><span>对话名称</span><input ref={field} autoFocus aria-label="对话名称" maxLength={120} value={title} disabled={busy} onChange={event=>setTitle(event.target.value)}/><small>{title.length}/120</small></label>:<><p className="conversation-management-title">{conversation.title}</p><p>这段对话及其消息将移至回收站，可随时恢复。</p><p className="conversation-management-impact">{loading?'正在检查关联记录…':detail?`保留 ${detail.turns.length} 轮对话、${detail.runs.length} 个关联任务和所有来源。项目文件和任务工作区保持完整。`:'关联记录读取失败，请关闭后重试。'}</p><p>正在回复、执行或排队的对话须先结束或暂停相关工作。</p></>}{error&&<p className="conversation-management-error" role="alert">{error}</p>}</div>
      <footer><button type="button" className="quiet-button" disabled={busy} onClick={onClose}>取消</button><button className={action==='delete'?'danger-button':'primary'} disabled={busy||loading||(action==='rename'?!title.trim():!detail)}>{busy&&<LoaderCircle size={15} className="spin"/>}{action==='rename'?'保存名称':'移至回收站'}</button></footer>
    </form>
  </dialog>
}

export function ConversationLibrary({workspace,projects,revision,onClose,onManage,onAction}:{workspace:string;projects:{workspace:string}[];revision:number;onClose:()=>void;onManage:(conversation:Conversation,command:ConversationManagementCommand)=>Promise<void>;onAction:(conversation:Conversation,action:ConversationMenuAction)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [project,setProject]=useState(workspace),[scope,setScope]=useState<ConversationListScope>('archived'),[query,setQuery]=useState('')
  const [items,setItems]=useState<Conversation[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState('')
  useEffect(()=>{dialog.current?.showModal();return()=>dialog.current?.close()},[])
  useEffect(()=>{let alive=true;setLoading(true);setError('');setItems([]);void window.foreman.listConversations(project,scope).then(values=>{if(alive)setItems(values)}).catch(value=>{if(alive)setError(errorMessage(value))}).finally(()=>{if(alive)setLoading(false)});return()=>{alive=false}},[project,scope,revision])
  const restore=async(item:Conversation)=>{setBusy(item.id);setError('');try{await onManage(item,{type:'restore'})}catch(value){setError(errorMessage(value))}finally{setBusy('')}}
  const visible=items.filter(item=>item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <dialog ref={dialog} className="conversation-library conversation-management-dialog" aria-label="归档与回收站" onKeyDown={cycleDialogFocus} onCancel={event=>{event.preventDefault();if(!busy)onClose()}}>
    <header><div><h2>归档与回收站</h2><p>按项目管理收起和删除的对话。</p></div><button className="quiet-button" disabled={!!busy} aria-label="关闭归档与回收站" onClick={onClose}><X size={17}/></button></header>
    <div className="conversation-library-tools"><label><span>项目</span><select aria-label="归档对话所属项目" value={project} disabled={!!busy} onChange={event=>setProject(event.target.value)}>{projects.map(value=><option key={value.workspace} value={value.workspace}>{projectName(value.workspace)}</option>)}</select></label><div className="conversation-library-tabs" role="group" aria-label="对话存放位置"><button aria-pressed={scope==='archived'} disabled={!!busy} onClick={()=>setScope('archived')}><Archive size={15}/>已归档</button><button aria-pressed={scope==='deleted'} disabled={!!busy} onClick={()=>setScope('deleted')}><Trash2 size={15}/>回收站</button></div><label className="conversation-library-search"><Search size={16}/><input type="search" aria-label="搜索归档或删除的对话" placeholder="搜索对话名称…" value={query} onChange={event=>setQuery(event.target.value)}/></label></div>
    <div className="conversation-library-list" aria-label={scope==='archived'?'已归档对话列表':'回收站对话列表'}>{error&&<p role="alert" className="conversation-management-error">{error}</p>}{loading?<p role="status">正在读取对话…</p>:!visible.length?<p className="conversation-library-empty">{query?'没有匹配的对话':scope==='archived'?'暂无归档对话':'回收站为空'}</p>:visible.map(item=><article key={item.id}><div><b>{item.title}</b><small>{scope==='archived'?'归档于':'删除于'} {new Date((scope==='archived'?item.archivedAt:item.deletedAt)??item.updatedAt).toLocaleString()}</small></div><button className="quiet-button accent-button" disabled={!!busy} aria-label={`恢复对话：${item.title}`} onClick={()=>void restore(item)}><RotateCcw size={15}/>恢复到列表</button>{scope==='archived'&&<ConversationActions conversation={item} disabled={!!busy} onAction={onAction}/>}</article>)}</div>
    <footer><p>删除的对话会一直保留在回收站，恢复后可继续使用。关联任务可在“任务”中查看。</p><button className="quiet-button" disabled={!!busy} onClick={onClose}>完成</button></footer>
  </dialog>
}
