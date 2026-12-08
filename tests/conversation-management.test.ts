import { rmSync } from './helpers/database'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ForemanDatabase } from './helpers/database'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { mergeConversationDetails } from '../src/renderer/src/conversation-state'

const input=(conversationId:string)=>({conversationId,requestId:randomUUID(),text:'保留这条消息',mode:'discuss' as const})
describe('对话管理与恢复',()=>{
  it('归档和回收站按项目分开，恢复后消息、任务、来源和关联均保留',()=>{
    const db=new ForemanDatabase(':memory:','/repo'),conversation=db.createConversation('/repo')
    const {turn}=db.beginConversationTurn(input(conversation.id))
    db.updateConversationTurn(turn.id,{status:'completed',response:'已记录'},['thinking'])
    const run=db.createRun({workspace:'/repo',title:'原任务',objective:'原目标'})
    db.updateRun(run.id,{status:'paused'});db.linkConversationResource(conversation.id,'run',run.id)
    db.saveConversation({...conversation,sources:[{id:'source',name:'参考资料',path:'/snapshot/fixture',kind:'text',bytes:10,sha256:'a'.repeat(64),addedAt:conversation.createdAt}],sourceVersion:1})
    db.createConversation('/other')
    db.manageConversation(conversation.id,{type:'archive',archived:true})
    expect(db.listConversations('/repo')).toHaveLength(0)
    expect(db.listConversations('/repo','archived').map(x=>x.id)).toEqual([conversation.id])
    db.manageConversation(conversation.id,{type:'delete'})
    expect(db.listConversations('/repo','archived')).toHaveLength(0)
    expect(db.listConversations('/other','deleted')).toHaveLength(0)
    expect(db.listConversations('/repo','deleted')[0].id).toBe(conversation.id)
    db.manageConversation(conversation.id,{type:'restore'})
    expect(db.listConversations('/repo')[0]).toMatchObject({id:conversation.id,sources:[{id:'source'}]})
    expect(db.conversationTurns(conversation.id)[0]).toMatchObject({text:'保留这条消息',response:'已记录'})
    expect(db.conversationForRun(run.id)).toBe(conversation.id)
    expect(db.getRunSummary(run.id)).toMatchObject({title:'原任务',status:'paused'})
  })
  it('手动名称不会被首条消息自动命名或迟到的来源/模型保存覆盖',()=>{
    const db=new ForemanDatabase(':memory:','/repo'),original=db.createConversation('/repo')
    db.manageConversation(original.id,{type:'rename',title:' 新对话 '})
    const {turn}=db.beginConversationTurn(input(original.id))
    db.updateConversationTurn(turn.id,{status:'completed'},['thinking'])
    expect(db.getConversation(original.id)?.title).toBe('新对话')
    db.manageConversation(original.id,{type:'rename',title:'我的长期讨论'})
    db.manageConversation(original.id,{type:'archive',archived:true})
    db.saveConversation({...original,title:'迟到的自动名称',sourceVersion:2})
    expect(db.getConversation(original.id)).toMatchObject({title:'我的长期讨论',archivedAt:expect.any(String),sourceVersion:2})
    expect(db.listConversations('/repo')).toHaveLength(0)
    db.manageConversation(original.id,{type:'delete'})
    db.saveConversation({...original,title:'更迟的名称'})
    expect(db.listConversations('/repo','deleted')[0]).toMatchObject({title:'我的长期讨论',managementVersion:4})
  })
  it('置顶优先排序，取消置顶及归档后回到正常时间顺序',()=>{
    const db=new ForemanDatabase(':memory:','/repo'),first=db.createConversation('/repo'),second=db.createConversation('/repo')
    db.saveConversation({...first,updatedAt:'2020-01-01T00:00:00.000Z'})
    db.manageConversation(first.id,{type:'pin',pinned:true})
    db.saveConversation({...second,updatedAt:'2090-01-01T00:00:00.000Z'})
    expect(db.listConversations('/repo')[0].id).toBe(first.id)
    db.manageConversation(first.id,{type:'pin',pinned:false})
    expect(db.listConversations('/repo')[0].id).toBe(second.id)
    db.manageConversation(first.id,{type:'pin',pinned:true})
    expect(db.manageConversation(first.id,{type:'archive',archived:true}).pinnedAt).toBeUndefined()
  })
  it.each(['','x'.repeat(121),'两行\n名称','含\u0000字符'])('无效名称 %j 不改变原记录',title=>{
    const db=new ForemanDatabase(':memory:','/repo'),conversation=db.createConversation('/repo')
    expect(()=>db.manageConversation(conversation.id,{type:'rename',title})).toThrow('对话名称')
    expect(db.getConversation(conversation.id)?.title).toBe('新对话')
  })
  it.each([{type:'delete' as const},{type:'archive' as const,archived:true}])('回复中的对话不能隐藏：$type',command=>{
    const db=new ForemanDatabase(':memory:','/repo'),conversation=db.createConversation('/repo')
    db.beginConversationTurn(input(conversation.id))
    expect(()=>db.manageConversation(conversation.id,command)).toThrow('正在回复')
    expect(db.listConversations('/repo')).toHaveLength(1)
  })
  it('排队或执行中的关联任务阻止删除，暂停后可安全删除',()=>{
    const db=new ForemanDatabase(':memory:','/repo'),conversation=db.createConversation('/repo')
    const run=db.createRun({workspace:'/repo',title:'执行中的任务',objective:'原目标'})
    db.linkConversationResource(conversation.id,'run',run.id)
    expect(()=>db.manageConversation(conversation.id,{type:'delete'})).toThrow('执行或排队')
    db.updateRun(run.id,{status:'paused'})
    db.manageConversation(conversation.id,{type:'delete'})
    expect(db.getRunSummary(run.id)?.status).toBe('paused')
  })
  it('正在推进的长期目标须先暂停，归档停止轮询且迟到的结果不能重新启动监控',()=>{
    const db=new ForemanDatabase(':memory:','/repo'),conversation=db.createConversation('/repo')
    const goal=db.createGoal({workspace:'/repo',title:'长期目标',objective:'完成验证',successCriteria:['测试通过'],constraints:[],priority:1,maxIterations:3,maxTaskAttempts:2},'fixture')
    db.linkConversationResource(conversation.id,'goal',goal.goal.id)
    expect(()=>db.manageConversation(conversation.id,{type:'archive',archived:true})).toThrow('先暂停目标')
    db.updateGoal(goal.goal.id,{status:'paused'})
    db.saveConversationGitHub(conversation.id,{enabled:true})
    db.manageConversation(conversation.id,{type:'archive',archived:true})
    db.saveConversationGitHub(conversation.id,{enabled:true,checkedAt:new Date().toISOString()})
    expect(db.conversationGitHub(conversation.id).enabled).toBe(false)
    expect(db.monitoredConversations()).toHaveLength(0)
    expect(db.getGoal(goal.goal.id)?.goal.status).toBe('paused')
  })
  it('归档、删除、名称在重启后仍保留，恢复不会重跑消息',()=>{
    const directory=mkdtempSync(join(tmpdir(),'foreman-chat-management-'))
    try{
      const file=join(directory,'state.db'),db=new ForemanDatabase(file,'/repo'),conversation=db.createConversation('/repo')
      db.manageConversation(conversation.id,{type:'rename',title:'待恢复的对话'})
      db.manageConversation(conversation.id,{type:'delete'})
      const reopened=new ForemanDatabase(file,'/repo')
      expect(reopened.listConversations('/repo')).toHaveLength(0)
      expect(reopened.listConversations('/repo','deleted')[0].title).toBe('待恢复的对话')
      reopened.manageConversation(conversation.id,{type:'restore'})
      expect(reopened.listConversations('/repo')[0].id).toBe(conversation.id)
      expect(reopened.conversationTurns(conversation.id)).toHaveLength(0)
    }finally{rmSync(directory,{recursive:true,force:true})}
  })
  it('运行时拒绝对非活动对话发消息或改配置，并保护正在执行的操作',()=>{
    const db=new ForemanDatabase(':memory:','/repo'),runner={startStored:vi.fn(),command:vi.fn(),isExecuting:vi.fn(()=>false)}
    const runtime=new ConversationRuntime(db,new ExecutorRegistry([]),runner),conversation=runtime.create('/repo').conversation
    runtime.manage(conversation.id,{type:'archive',archived:true})
    expect(()=>runtime.send(input(conversation.id))).toThrow('恢复对话')
    expect(()=>runtime.setModel(conversation.id,conversation.model)).toThrow('恢复对话')
    runtime.manage(conversation.id,{type:'restore'})
    const run=db.createRun({workspace:'/repo',title:'操作中的任务',objective:'原目标'});db.updateRun(run.id,{status:'awaiting_approval'});db.linkConversationResource(conversation.id,'run',run.id)
    runner.isExecuting.mockReturnValue(true)
    expect(()=>runtime.manage(conversation.id,{type:'delete'})).toThrow('正在处理操作')
    expect(runner.startStored).not.toHaveBeenCalled()
    expect(()=>runtime.manage(conversation.id,{type:'rename',title:'ok',extra:true} as never)).toThrow()
  })
  it('管理版本优先于相同或倒退的系统时钟，迟到轮询不回退标题',()=>{
    const db=new ForemanDatabase(':memory:','/repo'),conversation=db.createConversation('/repo')
    const current={conversation:{...conversation,title:'手动名称',managementVersion:2,updatedAt:'2025'},turns:[],runs:[],revisions:{}}
    const delayed={...current,conversation:{...conversation,title:'旧名称',managementVersion:1,updatedAt:'2026'}}
    expect(mergeConversationDetails(current,delayed).conversation.title).toBe('手动名称')
    const newer={...delayed,conversation:{...conversation,title:'更新名称',managementVersion:3,updatedAt:'2024'}}
    expect(mergeConversationDetails(current,newer).conversation.title).toBe('更新名称')
  })
  it('迟到的轮询不能覆盖刚重命名或恢复后的对话元数据',()=>{
    const db=new ForemanDatabase(':memory:','/repo'),conversation=db.createConversation('/repo')
    const old={conversation:{...conversation,updatedAt:'2020',archivedAt:'2019'},turns:[],runs:[],revisions:{}}
    const current={...old,conversation:{...conversation,title:'新名称',updatedAt:'2026',renamedAt:'2026',archivedAt:undefined}}
    expect(mergeConversationDetails(current,old).conversation).toMatchObject({title:'新名称',renamedAt:'2026',archivedAt:undefined})
  })
})
