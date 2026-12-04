import { useState } from 'react'
import type { ConversationDetail, ConversationPolicy } from '../../shared/conversations'

export function ConversationCoordination({ detail, onSaved }: { detail: ConversationDetail; onSaved: (detail: ConversationDetail) => void }) {
  const policy = detail.conversation.policy
  if (!policy || !detail.usage || !window.foreman.setConversationPolicy) return null
  const usage = detail.usage, waiting = detail.jobs?.filter(job => job.state === 'waiting').length ?? 0
  return <div className="conversation-coordination">
    <details><summary>对话预算 · {policy.maxConcurrentRuns} 个并发 · {usage.tasks}/{policy.maxTasks} 个任务 · {usage.modelCalls}/{policy.maxModelCalls} 次调用{waiting ? ` · ${waiting} 个排队` : ''}</summary>
      <div className="conversation-coordination-body"><p>已报告 {usage.tokens.toLocaleString()} tokens · ${usage.costUsd.toFixed(3)}{usage.unknownTokenCalls ? ` · ${usage.unknownTokenCalls} 次未报告 Token` : ''}{usage.unknownCostCalls ? ` · ${usage.unknownCostCalls} 次未报告费用` : ''}</p>
        <ConversationPolicyForm key={`${detail.conversation.id}:${detail.conversation.policyVersion}`} detail={detail} onSaved={onSaved} />
        <small>预算在后续模型调用前检查，单次调用可能超出剩余额度；预检用量不计入。未报告的费用不会当作零费用。</small>
      </div>
    </details>
    {usage.blockedReason && <p className="conversation-budget-block" role="status">{usage.blockedReason}</p>}
    {detail.summary && <details className="conversation-summary"><summary>上下文摘要 · {detail.summary.entries.length} 条早期消息 · 用户原文保留</summary><div className="conversation-summary-entries"><p>早期助手回复已缩略，完整原文仍在本对话中；主助手可按消息引用读取原文。</p>{detail.summary.entries.map(entry => <article key={entry.turnId}><b>用户要求</b><p>{entry.user}</p><small>{entry.assistant}{entry.assistantTruncated ? '…（已缩略）' : ''}</small><button type="button" className="quiet-button" onClick={() => document.getElementById(`conversation-turn-${entry.turnId}`)?.scrollIntoView({ block: 'center' })}>查看原文</button></article>)}</div></details>}
  </div>
}

function ConversationPolicyForm({ detail, onSaved }: { detail: ConversationDetail; onSaved: (detail: ConversationDetail) => void }) {
  const original = detail.conversation.policy!
  const [policy,setPolicy] = useState<ConversationPolicy>(original), [tokens,setTokens] = useState(original.tokenBudget?.toString() ?? ''), [cost,setCost] = useState(original.costBudgetUsd?.toString() ?? '')
  const [saving,setSaving] = useState(false), [error,setError] = useState(''), [saved,setSaved] = useState((detail.conversation.policyVersion ?? 0) > 1)
  const change = (key: keyof ConversationPolicy, value: number) => { setPolicy(previous => ({ ...previous,[key]: value })); setSaved(false) }
  return <form className="conversation-policy-form" onSubmit={event => {
    event.preventDefault(); setSaving(true); setError(''); setSaved(false)
    void window.foreman.setConversationPolicy!(detail.conversation.id, { ...policy, tokenBudget: tokens.trim() ? Number(tokens) : undefined, costBudgetUsd: cost.trim() ? Number(cost) : undefined }, detail.conversation.policyVersion ?? 0)
      .then(value => { onSaved(value); setSaved(true) }).catch(value => setError(value instanceof Error ? value.message : String(value))).finally(() => setSaving(false))
  }}>
    <label>并发任务上限<input aria-label="对话并发任务上限" type="number" min={1} max={4} required value={policy.maxConcurrentRuns} onChange={event => change('maxConcurrentRuns',Number(event.target.value))} disabled={saving} /></label>
    <label>任务总数上限<input aria-label="对话任务总数上限" type="number" min={1} max={100} required value={policy.maxTasks} onChange={event => change('maxTasks',Number(event.target.value))} disabled={saving} /></label>
    <label>模型调用上限<input aria-label="对话模型调用上限" type="number" min={1} max={1000} required value={policy.maxModelCalls} onChange={event => change('maxModelCalls',Number(event.target.value))} disabled={saving} /></label>
    <label>Token 上限<input aria-label="对话 Token 上限" type="number" min={1} max={100000000} placeholder="不限制" value={tokens} onChange={event => { setTokens(event.target.value); setSaved(false) }} disabled={saving} /></label>
    <label>费用上限（美元）<input aria-label="对话费用上限" type="number" min={0.001} max={10000} step="any" placeholder="不限制" value={cost} onChange={event => { setCost(event.target.value); setSaved(false) }} disabled={saving} /></label>
    <button className="quiet-button" disabled={saving}>{saving ? '正在保存…' : '保存对话预算'}</button>{saved && <span role="status">已保存</span>}{error && <p className="conversation-error" role="alert">{error}</p>}
  </form>
}
