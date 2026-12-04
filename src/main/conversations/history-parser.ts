import type { HistoryMessage, HistoryProvider } from '../../shared/connector-import'

export interface ParsedHistory {provider:HistoryProvider;sessionId:string;workspace:string;title:string;model?:string;effort?:string;createdAt:string;updatedAt:string;messages:HistoryMessage[];background:boolean}
const timestamp=(value:unknown,fallback:string)=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():fallback
const textContent=(content:unknown,user=false):string=>typeof content==='string'?content:Array.isArray(content)?content.filter(item=>item&&['text','input_text','output_text'].includes(item.type)&&typeof item.text==='string'&&(!user||!contextOnly(item.text))).map(item=>item.text).join('\n'):''
const contextOnly=(text:string)=>/^\s*(# AGENTS\.md instructions|<environment_context>|<permissions instructions>|<turn_aborted>|<system-reminder>)/.test(text)

/** Only public user/assistant text is imported. Tool payloads, credentials, system rules and reasoning are never executed or copied as configuration. */
export function parseNativeHistory(raw:string,expected:HistoryProvider|undefined,fallbackId:string,modifiedAt:string):ParsedHistory {
  const lines=raw.replace(/^\uFEFF/,'').split(/\r?\n/),messages:HistoryMessage[]=[],seen=new Map<string,number>(),messageKeys:Array<string|undefined>=[],parents=new Map<string,string|null>()
  let leaf=''
  let provider:HistoryProvider|undefined=expected,sessionId='',workspace='',title='',model='',effort='',createdAt=modifiedAt,updatedAt=modifiedAt,total=0,valid=0,background=false
  const push=(role:'user'|'assistant',text:string,at:string,key?:string)=>{
    if(!text.trim()||role==='user'&&contextOnly(text))return
    if(text.length>1_000_000||total+text.length>4_000_000||messages.length>=4000)throw new Error('会话内容过大，请在原生客户端查看或选择较小的历史文件。')
    if(key&&seen.has(key)){
      const index=seen.get(key)!,old=messages[index]
      // Native streaming records may repeat a message ID with a longer snapshot.
      if(text.startsWith(old.text)){total+=text.length-old.text.length;messages[index]={role,text,at}}
      return
    }
    if(key){seen.set(key,messages.length);leaf=key}
    messageKeys.push(key)
    messages.push({role,text,at});total+=text.length
  }
  for(const line of lines){
    if(!line.trim())continue
    let row:any
    try{row=JSON.parse(line)}catch{throw new Error('历史文件存在不完整或损坏的 JSON 记录，请稍后重新扫描。')}
    if(!row||typeof row!=='object'||Array.isArray(row))continue
    valid++
    if(!provider){if(row.type==='session_meta')provider='codex';else if(row.type==='session'&&row.version)provider='pi';else if(row.sessionId&&['user','assistant','custom-title','system'].includes(row.type))provider='claude'}
    const at=timestamp(row.timestamp,modifiedAt)
    const node=provider==='claude'?row.uuid:provider==='pi'?row.id:undefined,parent=provider==='claude'?row.parentUuid:row.parentId
    if(typeof node==='string'&&(parent===null||typeof parent==='string'))parents.set(node,parent)
    if(provider==='codex'){
      const payload=row.payload
      if(row.type==='session_meta'&&payload){background=payload.source==='exec'||payload.source==='subagent'||typeof payload.source==='object'&&payload.source!==null&&'subagent' in payload.source||payload.thread_source==='guardian_review';sessionId=String(payload.id??payload.session_id??'');workspace=typeof payload.cwd==='string'?payload.cwd:workspace;createdAt=timestamp(payload.timestamp,at)}
      if(row.type==='turn_context'&&payload){model=typeof payload.model==='string'?payload.model:model;effort=typeof payload.effort==='string'?payload.effort:effort;if(!workspace&&typeof payload.cwd==='string')workspace=payload.cwd}
      if(row.type==='response_item'&&payload?.type==='message'&&['user','assistant'].includes(payload.role))push(payload.role,textContent(payload.content,payload.role==='user'),at,payload.id)
    }else if(provider==='claude'){
      if(row.isSidechain)continue
      if(typeof row.sessionId==='string')sessionId=row.sessionId
      if(typeof row.cwd==='string')workspace=row.cwd
      if(row.type==='custom-title'&&typeof row.customTitle==='string')title=row.customTitle
      if(row.type==='assistant'&&typeof row.message?.model==='string')model=row.message.model
      if(['user','assistant'].includes(row.type)&&row.message?.role===row.type){const content=textContent(row.message.content,row.type==='user');push(row.type,content,at,row.uuid)}
    }else if(provider==='pi'){
      if(row.type==='session'){sessionId=typeof row.id==='string'?row.id:sessionId;workspace=typeof row.cwd==='string'?row.cwd:workspace;createdAt=at}
      if(row.type==='model_change'&&typeof row.modelId==='string')model=row.modelId
      if(row.type==='session_info'&&typeof row.name==='string')title=row.name
      if(row.type==='message'&&['user','assistant'].includes(row.message?.role))push(row.message.role,textContent(row.message.content,row.message.role==='user'),timestamp(row.message.timestamp,at),row.id)
    }
  }
  if(provider!=='codex'&&parents.size&&leaf){const branch=new Set<string>();let current:string|null|undefined=leaf;while(current&&!branch.has(current)){branch.add(current);current=parents.get(current)};for(let index=messages.length-1;index>=0;index--)if(messageKeys[index]&&!branch.has(messageKeys[index]!))messages.splice(index,1)}
  if(!provider||!valid||!messages.some(message=>message.role==='user'))throw new Error('没有找到可导入的公开对话。支持 Codex、Claude Code 和 Pi 的 JSONL 会话。')
  if(expected&&provider!==expected)throw new Error('历史文件与选择的客户端类型不匹配。')
  if(!title)title=messages.find(message=>message.role==='user')!.text.replace(/\s+/g,' ').slice(0,80)
  if(messages.length){createdAt=messages[0].at;updatedAt=messages.at(-1)!.at}
  return {provider,sessionId:sessionId||fallbackId,workspace,title:title.slice(0,160),model,effort,createdAt,updatedAt,messages,background}
}
