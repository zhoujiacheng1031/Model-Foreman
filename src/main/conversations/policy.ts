import { z } from 'zod'
import type { ConversationCall, ConversationPolicy, ConversationUsage } from '../../shared/conversations'

export const defaultConversationPolicy: ConversationPolicy = { maxConcurrentRuns: 2, maxTasks: 20, maxModelCalls: 80 }
export const conversationPolicySchema = z.object({ maxConcurrentRuns: z.number().int().min(1).max(4), maxTasks: z.number().int().min(1).max(100), maxModelCalls: z.number().int().min(1).max(1000),
  tokenBudget: z.number().int().min(1).max(100000000).optional(), costBudgetUsd: z.number().positive().max(10000).optional() }).strict()
export class ConversationBudgetError extends Error { constructor(message: string) { super(message); this.name = 'ConversationBudgetError' } }
export class ConversationCapacityError extends Error { constructor(message: string) { super(message); this.name = 'ConversationCapacityError' } }

export function conversationUsage(calls: ConversationCall[], tasks: number, policy: ConversationPolicy): ConversationUsage {
  const completed = calls.filter(call => call.state !== 'running')
  const tokens = calls.reduce((sum,call) => sum + (call.usage?.inputTokens ?? 0) + (call.usage?.outputTokens ?? 0),0)
  const costUsd = calls.reduce((sum,call) => sum + (call.usage?.costUsd ?? 0),0)
  const unknownTokenCalls = completed.filter(call => !call.usage).length
  const unknownCostCalls = completed.filter(call => call.usage?.costUsd === undefined).length
  const blockedReason = calls.length >= policy.maxModelCalls ? '对话模型调用次数已达上限，请在对话预算中调整后明确继续。'
    : policy.tokenBudget && unknownTokenCalls ? '部分调用未报告 Token 用量，无法核对当前 Token 上限；请检查记录或移除此上限后继续。'
    : policy.costBudgetUsd && unknownCostCalls ? '部分调用未报告费用，无法核对当前费用上限；请检查记录或移除此上限后继续。'
    : policy.tokenBudget && tokens >= policy.tokenBudget ? '对话 Token 预算已耗尽，请调整预算后明确继续。'
    : policy.costBudgetUsd && costUsd >= policy.costBudgetUsd ? '对话费用预算已耗尽，请调整预算后明确继续。' : undefined
  return { modelCalls: calls.length, activeCalls: calls.filter(call => call.state === 'running').length, tokens, costUsd, unknownTokenCalls, unknownCostCalls, tasks, blockedReason }
}
