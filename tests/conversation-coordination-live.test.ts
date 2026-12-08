import { rmSync } from './helpers/database'
import { approvePendingInstructions } from './helpers/conversation-instructions'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { CodexExecutor } from '../src/main/executors/codex'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { Orchestrator } from '../src/main/orchestrator'
import { recoveryFixture, step, waitFor } from './helpers/recovery'

it.skipIf(process.env.FOREMAN_CONVERSATION_BATCH_LIVE !== '1')('真实主助手批量委派三个隔离任务，受控并行、统计预算并读取摘要原文',async()=>{
  const f=await recoveryFixture([step('a')]);f.db.deleteRun(f.id)
  const model=process.env.FOREMAN_CONVERSATION_MODEL||'gpt-6.1-sol',codex=new CodexExecutor()
  let active=0,peak=0
  const registry=new ExecutorRegistry([{kind:'codex',probe:()=>codex.probe(),preflight:request=>codex.preflight(request),cancel:id=>codex.cancel(id),execute:async request=>{
    const worker=!request.runId.startsWith('conversation:');if(worker){active++;peak=Math.max(peak,active)}
    try{return await codex.execute(request)}finally{if(worker)active--}
  }}])
  for(const role of ['planner','implementer','reviewer'] as const)Object.assign(f.settings.roles[role],{executor:'codex',model,effort:'low'})
  f.settings.execution={maxParallelAgents:1,agents:[]}
  f.settings.verification.commands=['node -e "const fs=require(\'fs\');for(const file of fs.readdirSync(\'.\').filter(x=>x.endsWith(\'.txt\')))if(fs.readFileSync(file,\'utf8\')!==file.slice(0,-4))process.exit(1)"']
  f.db.saveSettings(f.settings)
  const orchestrator=new Orchestrator(f.db,registry,f.manager,()=>{}),runtime=new ConversationRuntime(f.db,registry,orchestrator)
  try{
    const id=runtime.create(f.root).conversation.id
    let sourceId=''
    for(let i=0;i<12;i++){
      const turn=f.db.beginConversationTurn({conversationId:id,requestId:randomUUID(),text:`历史背景 ${i}：保持既有接口，实际任务以当前明确需求为准。`,mode:'discuss'}).turn
      if(i===0)sourceId=turn.id
      f.db.updateConversationTurn(turn.id,{status:'completed',response:i<8?('方案 B 的背景说明，保留已有兼容性。'.repeat(450)+(i===0?'方案 B 的验收标识为 B-2718。':'')):'已记录历史背景。'},['thinking'])
    }
    runtime.startScheduler()
    runtime.send({conversationId:id,requestId:randomUUID(),text:'现在请使用 delegate_batch 批量委派三个完全独立的 quick 任务：a.txt、b.txt、c.txt；每个文件 UTF-8 内容严格等于对应单个字母 a、b、c，无换行、空白或 BOM。每个任务 files 只包含它自己的那个文件，workerId 为 default。保持其他文件不变，不创建额外测试文件，使用已配置的本地验证命令。不要把三个任务合成一个，也不要推送或合并。',mode:'auto'})
    await waitFor(()=>runtime.get(id).turns.at(-1)?.instructionProposal?.state==='pending'||runtime.get(id).turns.at(-1)?.status==='failed',360000)
    await approvePendingInstructions(runtime,id)
    await waitFor(()=>runtime.get(id).turns.at(-1)?.status==='failed'||runtime.get(id).runs.some(run=>['failed','paused','awaiting_review_approval'].includes(run.status))||(runtime.get(id).runs.length===3&&runtime.get(id).runs.every(run=>run.status==='completed')),360000)
    const detail=runtime.get(id)
    expect(detail.runs,JSON.stringify(detail.turns.at(-1))).toHaveLength(3)
    expect(detail.runs.every(run=>run.status==='completed'),JSON.stringify(detail.runs.map(run=>({title:run.title,status:run.status,error:run.error})))).toBe(true)
    expect(peak).toBeLessThanOrEqual(2);expect(peak).toBeGreaterThan(0)
    expect(new Set(detail.runs.map(run=>run.executionWorkspace)).size).toBe(3)
    for(const run of detail.runs){const file=run.fileScope![0];expect(readFileSync(join(run.executionWorkspace!,file),'utf8')).toBe(file.slice(0,-4));expect(run.verification?.status).toBe('passed');expect(run.reviewDecision?.verdict).toBe('approved')}
    const before=detail.usage!.modelCalls
    runtime.send({conversationId:id,requestId:randomUUID(),text:`请先用 read_context 读取历史消息 ${sourceId} 的完整助手回复，再告诉我方案 B 的验收标识。只回答，不修改或委派任务。`,mode:'discuss'})
    await waitFor(()=>['completed','failed'].includes(runtime.get(id).turns.at(-1)?.status??''),120000)
    const final=runtime.get(id)
    expect(final.turns.at(-1)?.response,final.turns.at(-1)?.error).toContain('B-2718')
    expect(final.usage!.modelCalls).toBeGreaterThanOrEqual(before+2)
    expect(final.summary?.entries.some(entry=>entry.turnId===sourceId&&entry.assistantTruncated)).toBe(true)
    const report={status:'passed',verifiedAt:new Date().toISOString(),realModel:true,model,platform:process.platform,delegatedRuns:3,isolatedWorkspaces:3,peakWorkerCalls:peak,maxConcurrentRuns:2,modelCalls:final.usage!.modelCalls,tokensReported:final.usage!.tokens,unknownCostCalls:final.usage!.unknownCostCalls,verification:'passed',review:'approved',summary:'source-preserved',historyRead:'passed',remoteWrites:0,delivery:'awaiting-explicit-user-delivery'}
    if(process.env.FOREMAN_CONVERSATION_REPORT)writeFileSync(process.env.FOREMAN_CONVERSATION_REPORT,JSON.stringify(report,null,2))
  }finally{runtime.shutdown();orchestrator.shutdown();rmSync(f.root,{recursive:true,force:true})}
},540000)
