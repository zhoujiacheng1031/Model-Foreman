import { useEffect, useRef } from 'react'
import { File, X } from 'lucide-react'
import { workspaceTabId } from './workspace-tabs'

export type WorkspaceActivity = 'conversations' | 'tasks' | 'scm' | 'goals' | 'memory' | 'settings'

export interface EditorTab {id:string;title:string;kind:'task';dirty?:boolean}
export function EditorTabs({tabs,active,onSelect,onClose}:{tabs:EditorTab[];active:string;onSelect:(id:string)=>void;onClose:(id:string)=>void}) {
  const bar=useRef<HTMLDivElement>(null)
  useEffect(()=>{bar.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'})},[active,tabs.length])
  // The sidebar owns page navigation. Tabs are useful only for multiple open documents.
  if(tabs.length<2||!tabs.some(tab=>tab.id===active))return null
  return <div className="ide-editor-bar" ref={bar}><div className="ide-editor-tabs" role="tablist" aria-label="工作区文档">{tabs.map((tab,index)=><div className={`ide-editor-tab ${active===tab.id?'selected':''}`} key={tab.id} data-kind={tab.id.split(':')[0]}><button id={workspaceTabId(tab.id)} role="tab" aria-selected={active===tab.id} tabIndex={active===tab.id?0:-1} title={tab.title} onClick={()=>onSelect(tab.id)} onKeyDown={event=>{const next=event.key==='ArrowRight'?(index+1)%tabs.length:event.key==='ArrowLeft'?(index+tabs.length-1)%tabs.length:event.key==='Home'?0:event.key==='End'?tabs.length-1:-1;if(next<0)return;event.preventDefault();onSelect(tabs[next].id);event.currentTarget.closest('[role=tablist]')?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()}}><File size={14}/><span>{tab.title}</span>{tab.dirty&&<i title="草稿已在本机保存">●</i>}</button><button aria-label={`关闭 ${tab.title}`} className="ide-tab-close" onClick={()=>onClose(tab.id)}><X size={12}/></button></div>)}</div></div>
}
