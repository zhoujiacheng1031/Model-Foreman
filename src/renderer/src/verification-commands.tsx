import { useEffect, useState } from 'react'
import type { ExecutionContract, VerificationCommandPlan, VerificationReport, VerificationSettings } from '../../shared/contracts'

export function verificationStatusLabel(status: VerificationReport['status']): string {
  return status === 'passed' ? '验证通过' : status === 'failed' ? '验证未通过' : '验证已跳过'
}

export function emptyVerificationMessage(report: VerificationReport): string {
  if (report.status === 'skipped') return verificationSkipMessage(report.commandPlan)
  if (report.status === 'failed') return '独立验证未通过，尚无命令结果。请查看日志中的失败原因。'
  return '此历史记录未保存逐项命令结果。'
}

export function verificationSkipMessage(plan?: VerificationCommandPlan): string {
  if (plan?.mode === 'disabled') return '独立验证已跳过：验证门禁已关闭'
  if (plan?.excluded.length) return '独立验证已跳过：计划中的验证命令均未纳入执行'
  return '独立验证已跳过：未发现可执行的验证命令'
}

export function VerificationExclusions({ plan }: { plan?: VerificationCommandPlan }) {
  if (!plan?.excluded.length) return null
  return <div className="verification-exclusions"><b>未纳入执行的命令 · {plan.excluded.length}</b>
    <ul>{plan.excluded.map(item => <li key={item.command}><code>{item.command}</code><span>{item.reason}</span></li>)}</ul>
  </div>
}

export function VerificationCommandPreview({ plan }: { plan: VerificationCommandPlan }) {
  return <section className="verification-command-preview" aria-label="验证命令预览">
    <h3>独立验证 · 将运行 {plan.commands.length} 条命令</h3>
    <p>{plan.mode === 'configured' ? '使用已保存的固定验证命令。' : plan.mode === 'disabled' ? '验证门禁已关闭，本任务不会运行独立验证。' : '已合并支持的合同命令与当前项目中自动发现的检查。'}执行前会按届时保存的设置重新解析。</p>
    {plan.commands.length > 0 ? <ol>{plan.commands.map(command => <li key={command}><code>{command}</code></li>)}</ol> : <p className="verification-plan-warning" role="status">{verificationSkipMessage(plan)}。请先核对是否需要在设置 → 验证门禁中配置检查。</p>}
    <VerificationExclusions plan={plan} />
  </section>
}

export function WorkspaceVerificationPreview({ workspace, settings }: { workspace: string; settings: VerificationSettings }) {
  const [revision, setRevision] = useState(0)
  const key = JSON.stringify([workspace, settings, revision])
  const [result, setResult] = useState<{ key: string; plan?: VerificationCommandPlan; failed?: boolean }>()
  useEffect(() => {
    let current = true
    const timer = setTimeout(() => {
      void window.foreman.previewWorkspaceVerification(workspace, settings).then(plan => {
        if (current) setResult({ key, plan })
      }).catch(() => { if (current) setResult({ key, failed: true }) })
    }, 250)
    return () => { current = false; clearTimeout(timer) }
  }, [key])
  const value = result?.key === key ? result : undefined
  return <section className="verification-command-preview" aria-label="当前项目验证预览" aria-busy={!value}>
    <h3>当前项目 · 将运行 {value?.plan?.commands.length ?? '…'} 条命令</h3>
    <p>仅预览，不执行命令。任务计划中的受支持检查会在批准前合并展示。</p>
    {value?.failed ? <p role="alert">预览未完成，请检查命令格式与当前项目。<button type="button" className="quiet-button" onClick={() => setRevision(value => value + 1)}>重新预览</button></p>
      : value?.plan ? <>{value.plan.commands.length ? <ol>{value.plan.commands.map(command => <li key={command}><code>{command}</code></li>)}</ol> : <p role="status">{verificationSkipMessage(value.plan)}。可在上方配置项目需要的检查命令。</p>}<VerificationExclusions plan={value.plan}/></>
      : <p role="status">正在读取项目检查…</p>}
  </section>
}

export function useVerificationPreview(runId: string, contract: ExecutionContract | undefined, enabled: boolean) {
  const [revision, setRevision] = useState(0)
  const key = `${runId}:${JSON.stringify(contract)}:${revision}`
  const [result, setResult] = useState<{ key: string; plan?: VerificationCommandPlan; error?: string }>()
  useEffect(() => {
    if (!enabled || !contract) return
    let current = true
    void window.foreman.previewVerification(runId, contract).then(plan => {
      if (current) setResult({ key, plan })
    }).catch(error => {
      if (current) setResult({ key, error: error instanceof Error ? error.message : String(error) })
    })
    return () => { current = false }
  }, [key, enabled])
  return { plan: result?.key === key ? result.plan : undefined, error: result?.key === key ? result.error : undefined, reload: () => setRevision(value => value + 1) }
}
