import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, FolderOpen, Github, Search, X } from 'lucide-react'
import { cycleDialogFocus } from './dialog-focus'

export const projectName=(path:string)=>path.split(/[\\/]/).filter(Boolean).at(-1)||path
export function ProjectSwitcher({workspace,projects,anchor,busy,error,onClose,onSelect,onOpen,onClone}:{
  workspace:string;projects:{workspace:string}[];anchor:{left:number;top:number;bottom:number};busy:boolean;error?:string
  onClose:()=>void;onSelect:(path:string)=>void;onOpen:()=>void;onClone:(url:string)=>void
}) {
  const ref=useRef<HTMLDivElement>(null),[query,setQuery]=useState(''),[cloning,setCloning]=useState(false),[url,setUrl]=useState('')
  const closeRef=useRef(onClose),busyRef=useRef(busy);closeRef.current=onClose;busyRef.current=busy
  useEffect(()=>{const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;ref.current?.querySelector<HTMLInputElement>('input')?.focus();const outside=(event:PointerEvent)=>{if(!busyRef.current&&!ref.current?.contains(event.target as Node))closeRef.current()};const key=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!busyRef.current){event.preventDefault();event.stopPropagation();closeRef.current()}};document.addEventListener('pointerdown',outside);document.addEventListener('keydown',key);return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);if(previous?.isConnected)previous.focus()}},[])
  const matching=projects.filter(project=>project.workspace.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const bottom=anchor.top>window.innerHeight*.6,left=Math.max(10,Math.min(anchor.left,window.innerWidth-350))
  return <div ref={ref} className="project-switcher" role="dialog" aria-label="切换项目" onKeyDown={cycleDialogFocus} style={{left,...(bottom?{bottom:window.innerHeight-anchor.top+8}:{top:anchor.bottom+8})}}>
    <header><b>{cloning?'从 GitHub 克隆':'切换项目'}</b><button className="quiet-button" aria-label="关闭项目选择" disabled={busy} onClick={onClose}><X size={15}/></button></header>
    {cloning?<form onSubmit={event=>{event.preventDefault();if(url.trim()&&!busy)onClone(url.trim())}}><label><span>GitHub 仓库地址</span><input autoFocus aria-label="GitHub 仓库地址" value={url} disabled={busy} onChange={event=>setUrl(event.target.value)} placeholder="https://github.com/owner/repo"/></label><footer><button type="button" className="quiet-button" disabled={busy} onClick={()=>setCloning(false)}><ChevronLeft size={13}/>返回</button><button className="primary" disabled={!url.trim()||busy}>{busy?'正在克隆…':'克隆并打开'}</button></footer></form>:<><label className="project-switcher-search"><Search size={14}/><input aria-label="搜索项目" placeholder="查找项目…" value={query} onChange={event=>setQuery(event.target.value)}/></label><nav aria-label="最近项目">{matching.map(project=><button key={project.workspace} title={project.workspace} aria-current={workspace===project.workspace?'true':undefined} disabled={busy} onClick={()=>onSelect(project.workspace)}><FolderOpen size={15}/><span><b>{projectName(project.workspace)}</b><small>{project.workspace}</small></span>{workspace===project.workspace&&<Check size={14}/>}</button>)}{!matching.length&&<p className="project-switcher-empty" role="status">没有匹配的项目，可打开其他文件夹。</p>}</nav><div className="project-switcher-actions"><button disabled={busy} onClick={onOpen}><FolderOpen size={15}/>打开文件夹…</button><button disabled={busy} onClick={()=>setCloning(true)}><Github size={15}/>从 GitHub 克隆…</button></div></>}
    {error&&<p className="project-switcher-error" role="alert">{error}</p>}
  </div>
}
