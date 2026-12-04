import type { ExecutionGuard } from '../executors/registry'
import type { ExecuteRequest, ExecuteResult } from '../executors/types'
import { ForemanDatabase } from '../storage/database'
import { ConversationBudgetError } from './policy'
import { assertConversationSlot } from './scheduler'

export class ConversationBudget implements ExecutionGuard {
  constructor(private readonly db: ForemanDatabase) {}
  assertCanExecute(runId: string) {
    const owner = this.db.conversationForRun(runId)
    if (!owner) return
    assertConversationSlot(this.db, runId)
    const usage = this.db.conversationUsage(owner)
    if (usage.blockedReason) throw new ConversationBudgetError(usage.blockedReason)
  }
  async execute(request: ExecuteRequest, next: () => Promise<ExecuteResult>) {
    this.assertCanExecute(request.runId)
    const call = this.db.reserveConversationCall(request.runId)
    try {
      const result = await next()
      if (call) this.db.finishConversationCall(call, result.usage, result.exitCode !== 0)
      return result
    } catch (error) {
      if (call) this.db.finishConversationCall(call, undefined, true)
      throw error
    }
  }
}
