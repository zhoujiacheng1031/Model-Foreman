import { createHash, randomUUID } from 'node:crypto'
import type { ConversationTurn, ConversationSummary, ConversationSummaryEntry } from '../../shared/conversations'
import { ForemanDatabase } from '../storage/database'

export class ConversationContext {
  constructor(private readonly db: ForemanDatabase, private readonly threshold = 60000) {}
  build(id: string) {
    const turns = this.db.conversationTurns(id)
    const full = turns.map(this.entry)
    const size = JSON.stringify(full).length
    if (size <= this.threshold || turns.length <= 4) return { history: full, summary: undefined }
    const archived = turns.slice(0,-4)
    const sourceHash = createHash('sha256').update(JSON.stringify(archived.map(turn => [turn.id,turn.version,turn.text,turn.response,turn.intervention]))).digest('hex')
    let summary = this.db.getConversationSummary(id)
    if (summary?.sourceHash !== sourceHash) {
      const entries: ConversationSummaryEntry[] = archived.map(turn => ({ turnId: turn.id, user: turn.text, assistant: (turn.response ?? '').slice(0,600), assistantTruncated: (turn.response?.length ?? 0) > 600||!!turn.instructionProposal,
        clarification:turn.clarification,instructions:turn.instructionProposal?{state:turn.instructionProposal.state,titles:turn.instructionProposal.tasks.map(task=>task.title),detailsTruncated:true}:undefined,
        runIds: [...(turn.runId ? [turn.runId] : []),...(turn.runIds ?? [])], intervention: turn.intervention, sources:turn.sources?.map(source=>({id:source.id,name:source.name,path:source.path,kind:source.kind,sha256:source.sha256})) }))
      summary = { id: randomUUID(), conversationId: id, sourceHash, createdAt: new Date().toISOString(), entries, originalChars: JSON.stringify(archived.map(this.entry)).length, summaryChars: JSON.stringify(entries).length }
      this.db.saveConversationSummary(summary)
    }
    return { history: full.slice(-4), summary }
  }
  read(id: string, ids: string[]) {
    const turns = this.db.conversationTurns(id)
    const selected = ids.map(id => { const turn = turns.find(turn => turn.id === id); if (!turn) throw new Error('历史消息不属于当前对话'); return this.entry(turn) })
    if (JSON.stringify(selected).length > 80000) throw new Error('本次历史原文较长，请减少一次读取的消息数量')
    return selected
  }
  private entry(turn: ConversationTurn) { return { turnId: turn.id, user: turn.text, mode: turn.mode, assistant: turn.response, status: turn.status, runId: turn.runId, runIds: turn.runIds, targetRunId: turn.targetRunId, intervention: turn.intervention, goalProposal:turn.goalProposal, clarification:turn.clarification,instructionProposal:turn.instructionProposal?{kind:turn.instructionProposal.kind,state:turn.instructionProposal.state,tasks:turn.instructionProposal.tasks}:undefined,suggestedDeliveryRunId:turn.suggestedDeliveryRunId, sources:turn.sources?.map(source=>({id:source.id,name:source.name,path:source.path,kind:source.kind,sha256:source.sha256})) } }
}
