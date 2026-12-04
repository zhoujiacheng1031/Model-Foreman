import type { RunSummary, TaskWorkflow } from '../../shared/contracts'
import { taskWorkflows } from '../../shared/task-workflow'
import { hasPassedVerification, reviewDeliveryBlockers } from '../../shared/review-policy'
import './task-workflow.css'

export function TaskWorkflowPicker({ value, onChange }: { value: TaskWorkflow; onChange: (workflow: TaskWorkflow) => void }) {
  return <fieldset className="task-workflow-picker"><legend>任务流程</legend><div>
    {taskWorkflows.map(workflow => <label key={workflow.id} className={value === workflow.id ? 'selected' : ''}>
      <span><input type="radio" name="task-workflow" value={workflow.id} checked={value === workflow.id} onChange={() => onChange(workflow.id)} /><b>{workflow.label}</b></span>
      <small>{workflow.description}</small>
    </label>)}
  </div></fieldset>
}

export function ReviewDeliveryGate({ run, accepted, busy, onAccept, onReverify }: {
  run: RunSummary; accepted: boolean; busy: boolean; onAccept: (accepted: boolean) => void; onReverify: () => void
}) {
  const blockers = reviewDeliveryBlockers(run, accepted)
  const skipped = run.verification?.status === 'skipped'
  return <div className="review-delivery-gate">
    {blockers.length > 0 && <div className="verification-plan-warning" role="note">{blockers.map(reason => <p key={reason}>{reason}</p>)}</div>}
    {skipped && run.workflow !== 'strict' && <label className="review-skip-ack"><input type="checkbox" checked={accepted} disabled={busy} onChange={event => onAccept(event.target.checked)} /><span>我已人工检查，并确认本次改动未经过自动验证。</span></label>}
    {!hasPassedVerification(run.verification) && <div className="review-reverify"><span>可先在设置 → 验证门禁中配置命令，再重新验证；已完成的实现会保留。</span><button type="button" className="quiet-button" disabled={busy || !run.implementationReport} onClick={onReverify}>重新验证与审核</button></div>}
  </div>
}
