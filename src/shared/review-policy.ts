import type { RunSummary, VerificationReport } from './contracts'

export function hasPassedVerification(report?: VerificationReport): boolean {
  return report?.origin === 'foreman-local-verifier' && report.status === 'passed' && report.passed
    && report.checks.length > 0 && report.checks.every(check => check.passed && check.exitCode === 0)
}

// The UI and the state transition use the same rules. Model confidence alone cannot approve delivery.
export function reviewDeliveryBlockers(run: RunSummary, acceptSkippedVerification = false): string[] {
  const reasons: string[] = []
  if (run.reviewDecision?.verdict !== 'approved') reasons.push('独立审核尚未通过。')
  if (run.reviewDecision?.findings.some(finding => finding.severity === 'critical' || finding.severity === 'major')) reasons.push('审核仍有严重或主要问题，请先返工。')
  if (!run.implementationReport) reasons.push('缺少实现报告。')
  else if (run.implementationReport.unresolved.length) reasons.push('实现报告仍有未解决事项，请先返工。')
  if (run.verification?.status === 'skipped') {
    if (run.workflow === 'strict') reasons.push('严格流程要求独立验证通过，请配置验证命令后重新验证。')
    else if (!acceptSkippedVerification) reasons.push('独立验证已跳过，需明确确认未经过自动验证后才能交付。')
  } else if (!hasPassedVerification(run.verification)) reasons.push('缺少通过的独立验证证据，请先重新验证。')
  return reasons
}
