import { createHash, randomUUID } from 'node:crypto'
import { lstat, readdir, open, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { HistoryImportPlan, HistoryImportPreview, HistoryImportRequest, HistoryImportResult, HistoryImportSession, HistoryProvider } from '../../shared/connector-import'
import type { ConversationTurn } from '../../shared/conversations'
import type { RoleConfig } from '../../shared/contracts'
import { connectorEnabled } from '../../shared/connector-preferences'
import { defaultConversationPolicy } from './policy'
import type { ForemanDatabase } from '../storage/database'
import { parseNativeHistory, type ParsedHistory } from './history-parser'

const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex')
// Stable UUIDv8 values satisfy the same runtime contracts as conversations created in the app.
const historyUUID=(key:string)=>{
  const bytes=Buffer.from(hash('model-foreman:history:v1\0'+key).slice(0,32),'hex')
  bytes[6]=(bytes[6]&15)|128;bytes[8]=(bytes[8]&63)|128
  const value=bytes.toString('hex')
  return `${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20)}`
}
const providers:HistoryProvider[]=['codex','claude','pi']
const maxFileBytes=128*1024*1024,maxFiles=300,maxScanBytes=256*1024*1024
/** Imported metadata must not initiate network-share authentication while scanning. */
export function historyWorkspace(path:string):string { return isAbsolute(path)&&!/^[/\\]{2}/.test(path)?resolve(path):'' }
interface Source {file:string;provider?:HistoryProvider;root?:string}
interface Candidate {source:Source;digest:string;summary:HistoryImportSession}
interface Plan {expires:number;candidates:Map<string,Candidate>;public:HistoryImportPlan}

export class ConnectorHistoryImport {
  private plans=new Map<string,Plan>()
  private scanning=false
  private importing=false
  constructor(private readonly db:ForemanDatabase,private readonly home=homedir()){}
  private roots(provider:HistoryProvider):string[]{
    const config=this.db.getSettings().connectors
    if(provider==='codex')return [join(config?.codex?.homePath||config?.codex?.environment?.CODEX_HOME||process.env.CODEX_HOME||join(this.home,'.codex'),'sessions')]
    if(provider==='claude')return [join(config?.claude?.environment?.CLAUDE_CONFIG_DIR||process.env.CLAUDE_CONFIG_DIR||join(this.home,'.claude'),'projects')]
    return [join(process.env.PI_CODING_AGENT_DIR||join(this.home,'.pi','agent'),'sessions')]
  }
  async scan(selected:HistoryProvider[]):Promise<HistoryImportPlan>{
    if(!Array.isArray(selected)||!selected.length||selected.some(value=>!providers.includes(value))||selected.length>3)throw new Error('请选择有效的历史来源。')
    if(this.scanning)throw new Error('正在扫描本地历史，请等待完成。')
    this.scanning=true
    try{
      const sources:Source[]=[],warnings:string[]=[]
      for(const provider of [...new Set(selected)]){
        for(const root of this.roots(provider)){
          let realRoot:string
          try{realRoot=await realpath(root)}catch{continue}
          const walk=async(folder:string,depth:number)=>{
            if(depth>5||sources.length>=3000)return
            let entries
            try{entries=await readdir(folder,{withFileTypes:true})}catch{warnings.push(`${provider} 部分历史目录无法读取。`);return}
            for(const entry of entries){
              if(sources.length>=3000)break
              if(entry.isSymbolicLink())continue
              const file=join(folder,entry.name)
              if(entry.isDirectory()&&!['subagents','tool-results'].includes(entry.name))await walk(file,depth+1)
              else if(entry.isFile()&&entry.name.endsWith('.jsonl'))sources.push({file,root:realRoot,provider})
            }
          }
          await walk(realRoot,0)
        }
      }
      const dated=await Promise.all(sources.map(async source=>({source,mtime:(await stat(source.file).catch(()=>null))?.mtimeMs??0})))
      dated.sort((a,b)=>b.mtime-a.mtime)
      if(dated.length>maxFiles)warnings.push(`本次预览最近 ${maxFiles} 个会话文件；还可使用“选择历史文件”导入其他记录。`)
      return await this.plan(dated.slice(0,maxFiles).map(value=>value.source),warnings)
    }finally{this.scanning=false}
  }
  async files(paths:string[]):Promise<HistoryImportPlan>{
    if(!Array.isArray(paths)||paths.length>100||paths.some(file=>typeof file!=='string'||extname(file).toLowerCase()!=='.jsonl'))throw new Error('请选择 JSONL 历史文件。')
    return this.plan(paths.map(file=>({file:resolve(file)})),[])
  }
  private async read(source:Source){
    const info=await lstat(source.file)
    if(!info.isFile()||info.isSymbolicLink()||info.size>maxFileBytes)throw new Error('历史文件不可读取、为链接或超过 128 MB。')
    const file=await realpath(source.file)
    if(source.root){const path=relative(source.root,file);if(path==='..'||path.startsWith('../')||path.startsWith('..\\')||isAbsolute(path))throw new Error('历史文件已移出来源目录。')}
    const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0))
    try{
      const chunks:Buffer[]=[];let bytes=0
      for await(const chunk of handle.createReadStream({autoClose:false})){bytes+=chunk.length;if(bytes>maxFileBytes)throw new Error('历史文件过大。');chunks.push(chunk)}
      return {data:Buffer.concat(chunks),modifiedAt:info.mtime.toISOString()}
    }finally{await handle.close()}
  }
  private async plan(sources:Source[],warnings:string[]):Promise<HistoryImportPlan>{
    this.expire()
    const candidates=new Map<string,Candidate>();let bytes=0,skipped=0,scanned=0
    for(const source of sources){
      try{
        scanned++
        const size=(await stat(source.file)).size
        if(size>maxFileBytes){skipped++;continue}
        if(bytes+size>maxScanBytes){warnings.push('本次扫描已达到 256 MB 上限，可按客户端分别扫描或选择历史文件。');break}
        bytes+=size
        const {data,modifiedAt}=await this.read(source),parsed=parseNativeHistory(data.toString('utf8'),source.provider,hash(source.file),modifiedAt)
        if(source.root&&parsed.background)continue
        const id=historyUUID(parsed.provider+'\0'+parsed.sessionId)
        if(candidates.has(id))continue
        const workspace=historyWorkspace(parsed.workspace)
        const workspaceAvailable=!!workspace&&(await stat(workspace).catch(()=>null))?.isDirectory()===true
        candidates.set(id,{source,digest:hash(data),summary:{id,provider:parsed.provider,title:parsed.title,workspace,updatedAt:parsed.updatedAt,messageCount:parsed.messages.length,alreadyImported:!!this.db.getConversation(id),workspaceAvailable}})
      }catch{skipped++}
    }
    if(skipped)warnings.push(`${skipped} 个文件损坏、过大或没有公开会话，已跳过；原文件未改动。`)
    const token=randomUUID(),expires=Date.now()+15*60_000
    const result:HistoryImportPlan={token,expiresAt:new Date(expires).toISOString(),sessions:[...candidates.values()].map(value=>value.summary).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)),warnings:[...new Set(warnings)],scannedFiles:scanned}
    this.plans.set(token,{expires,candidates,public:result})
    return result
  }
  private expire(){for(const [id,plan] of this.plans)if(plan.expires<Date.now())this.plans.delete(id);while(this.plans.size>=4)this.plans.delete(this.plans.keys().next().value!)}
  private candidate(token:string,id:string):Candidate{
    const plan=this.plans.get(token)
    if(!plan||plan.expires<Date.now())throw new Error('导入预览已过期，请重新扫描。')
    const candidate=plan.candidates.get(id)
    if(!candidate)throw new Error('会话不在此导入预览中。')
    return candidate
  }
  private async verified(candidate:Candidate):Promise<ParsedHistory>{
    const {data,modifiedAt}=await this.read(candidate.source)
    if(hash(data)!==candidate.digest)throw new Error('原始记录在预览后已变化，请重新扫描再导入。')
    return parseNativeHistory(data.toString('utf8'),candidate.source.provider,hash(candidate.source.file),modifiedAt)
  }
  async preview(token:string,id:string):Promise<HistoryImportPreview>{
    const candidate=this.candidate(token,id),parsed=await this.verified(candidate),messages=parsed.messages
    return {session:candidate.summary,messages:messages.length<=12?messages:[...messages.slice(0,6),...messages.slice(-6)],previewTruncated:messages.length>12}
  }
  private model(parsed:ParsedHistory):RoleConfig{
    const settings=this.db.getSettings(),fallback=settings.roles.planner,kind=parsed.provider
    if(kind==='pi'||!connectorEnabled(settings,kind))return {...fallback}
    const definition=settings.models[kind].find(value=>value.id===parsed.model)
    if(!definition)return {...fallback}
    return {...fallback,executor:kind,model:definition.id,effort:definition.efforts.find(value=>value===parsed.effort)??definition.efforts.find(value=>value==='high')??definition.efforts[0],...(fallback.executor!==kind?{skills:[],skillMode:'auto' as const}:{})}
  }
  async commit(input:HistoryImportRequest):Promise<HistoryImportResult>{
    if(this.importing)throw new Error('正在导入，请等待完成。')
    if(!input||typeof input.token!=='string'||!Array.isArray(input.sessionIds)||!input.sessionIds.length||input.sessionIds.length>maxFiles||input.sessionIds.some(id=>typeof id!=='string')||!['current','original'].includes(input.destination))throw new Error('导入选择无效。')
    const entries=[...new Set(input.sessionIds)].map(id=>this.candidate(input.token,id))
    this.importing=true
    const result:HistoryImportResult={imported:[],skipped:0,failed:[]}
    try{
      for(const candidate of entries){
        const id=candidate.summary.id
        if(this.db.getConversation(id)){result.skipped++;continue}
        try{
          const parsed=await this.verified(candidate),workspace=input.destination==='current'?this.db.getSettings().workspace:candidate.summary.workspace
          if(!workspace||!isAbsolute(workspace)||!(await stat(workspace).catch(()=>null))?.isDirectory())throw new Error('项目目录不可用，请选择导入到当前项目。')
          const model=this.model(parsed),turns:ConversationTurn[]=[]
          let current:ConversationTurn|undefined
          for(const message of parsed.messages){
            if(message.role==='user'){
              current={id:historyUUID(`${id}:turn:${turns.length}`),conversationId:id,requestId:historyUUID(`${id}:request:${turns.length}`),text:message.text,mode:'discuss',status:'completed',model,createdAt:message.at,updatedAt:message.at,version:1};turns.push(current)
            }else if(current){current.response=[current.response,message.text].filter(Boolean).join('\n\n');current.updatedAt=message.at}
          }
          const conversation={id,workspace:resolve(workspace),title:parsed.title,model,policy:{...defaultConversationPolicy},policyVersion:1,createdAt:parsed.createdAt,updatedAt:parsed.updatedAt,importSource:{provider:parsed.provider,sessionId:parsed.sessionId,importedAt:new Date().toISOString()}}
          if(this.db.importConversationHistory(conversation,turns))result.imported.push({id,title:conversation.title,workspace:conversation.workspace});else result.skipped++
        }catch(error){result.failed.push({id,message:error instanceof Error?error.message:'此会话未导入，请重新扫描。'})}
      }
      return result
    }finally{this.importing=false}
  }
}
