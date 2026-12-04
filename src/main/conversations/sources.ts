import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ConversationSource, ConversationSourcePreview } from '../../shared/conversations'
import type { ForemanDatabase } from '../storage/database'

const imageTypes: Record<string,string> = { '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif' }
const maximumBytes = 10 * 1024 * 1024

/** Immutable copies keep references available after clipboard files disappear or the app restarts. */
export class ConversationSources {
  private readonly writing = new Set<string>()
  constructor(private readonly db: ForemanDatabase, private readonly root: string) {}
  private conversation(id: string) { const value=this.db.getConversation(id);if(!value)throw new Error('对话不存在');return value }
  private mutable(id: string) {
    const conversation=this.conversation(id)
    if(conversation.deletedAt||conversation.archivedAt)throw new Error('请先恢复对话，再修改来源')
    if(this.db.conversationTurns(id).some(turn=>['thinking','delegating'].includes(turn.status)))throw new Error('请等待本轮回复结束后修改来源')
  }
  async add(id: string, paths: string[]) {
    this.mutable(id)
    if(this.writing.has(id))throw new Error('来源正在保存，请稍后重试')
    this.writing.add(id)
    const written:string[]=[]
    try {
      const sources=[...(this.conversation(id).sources??[])]
      await mkdir(this.root,{recursive:true})
      for(const path of paths){
        const info=await stat(path)
        if(!info.isFile()||info.size>maximumBytes)throw new Error(`${basename(path)}：请选择不超过 10 MB 的文件`)
        const bytes=await readFile(path)
        if(bytes.length>maximumBytes)throw new Error(`${basename(path)} 超过 10 MB，未保存本次来源`)
        const sha256=createHash('sha256').update(bytes).digest('hex'),name=basename(path)
        if(sources.some(source=>source.sha256===sha256&&source.name===name))continue
        if(sources.length>=12)throw new Error('每个对话最多保留 12 个来源，请先移除不再需要的引用')
        const sourceId=randomUUID(),suffix=extname(name).toLowerCase(),mime=imageTypes[suffix]
        let text:string|undefined
        if(!mime&&!bytes.includes(0)){try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{/* Binary file reference. */}}
        const storedPath=join(this.root,`${sourceId}${/^\.[a-z0-9]{1,12}$/.test(suffix)?suffix:''}`)
        await writeFile(storedPath,bytes,{flag:'wx'});written.push(storedPath)
        sources.push({id:sourceId,name,path:storedPath,kind:mime?'image':text!==undefined?'text':'file',mime,bytes:bytes.length,sha256,addedAt:new Date().toISOString(),...(text!==undefined?{excerpt:text.slice(0,2000),excerptTruncated:text.length>2000}:{})})
      }
      this.mutable(id)
      this.db.saveConversation({...this.conversation(id),sources,sourceVersion:(this.conversation(id).sourceVersion??0)+1,updatedAt:new Date().toISOString()})
      return sources
    }catch(error){await Promise.all(written.map(path=>rm(path,{force:true})));throw error}
    finally{this.writing.delete(id)}
  }
  remove(id:string,sourceId:string){
    this.mutable(id)
    if(this.writing.has(id))throw new Error('来源正在保存，请稍后重试')
    const conversation=this.conversation(id)
    // Earlier messages retain their snapshots even after the current reference is removed.
    this.db.saveConversation({...conversation,sources:(conversation.sources??[]).filter(source=>source.id!==sourceId),sourceVersion:(conversation.sourceVersion??0)+1,updatedAt:new Date().toISOString()})
  }
  private async readVerified(source:ConversationSource){
    const root=await realpath(this.root),file=await realpath(source.path),inside=relative(root,file)
    if(!inside||isAbsolute(inside)||inside==='..'||inside.startsWith(`..${sep}`)||resolve(root,inside)!==file)throw new Error('来源路径不再有效')
    const bytes=await readFile(file)
    if(bytes.length>maximumBytes||createHash('sha256').update(bytes).digest('hex')!==source.sha256)throw new Error('来源快照已变化，请重新添加文件')
    return bytes
  }
  async verify(id:string,sources:ConversationSource[]){
    const conversation=this.conversation(id),known=[...(conversation.sources??[]),...this.db.conversationTurns(id).flatMap(turn=>turn.sources??[])]
    for(const source of sources){
      if(!known.some(value=>value.id===source.id&&value.sha256===source.sha256&&value.path===source.path))throw new Error('来源不属于当前对话')
      await this.readVerified(source)
    }
  }
  async preview(id:string,sourceId:string):Promise<ConversationSourcePreview>{
    const conversation=this.conversation(id)
    const source=[...(conversation.sources??[]),...this.db.conversationTurns(id).flatMap(turn=>turn.sources??[])].find(source=>source.id===sourceId)
    if(!source)throw new Error('来源不属于当前对话')
    const bytes=await this.readVerified(source)
    if(source.kind==='image'&&Object.values(imageTypes).includes(source.mime??''))return{source,dataUrl:`data:${source.mime};base64,${bytes.toString('base64')}`}
    if(source.kind==='text'){const text=bytes.toString('utf8');return{source,text:text.slice(0,128000),truncated:text.length>128000}}
    return{source,text:'此文件已作为引用保留。预览支持 UTF-8 文本与常见图片；其他格式由所选原生客户端读取。'}
  }
}
