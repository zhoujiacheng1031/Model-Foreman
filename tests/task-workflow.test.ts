import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { RunSummary } from '../src/shared/contracts'
import { hasPassedVerification, reviewDeliveryBlockers } from '../src/shared/review-policy'
import { ReviewDeliveryGate, TaskWorkflowPicker } from '../src/renderer/src/task-workflow'
import { emptyTaskDraft, readTaskDraft, storeTaskDraft } from '../src/renderer/src/task-draft'
import { taskProgress } from '../src/renderer/src/task-progress'
import { hasDraftContent } from '../src/renderer/src/workspace-documents'

const run: RunSummary = { id: 'r', title: '交付', objective: '检查文件', workspace: '/repo', status: 'awaiting_review_approval', createdAt: '', updatedAt: '',
  implementationReport: { summary: '已实现', filesChanged: [], commandsRun: [], unresolved: [] },
  reviewDecision: { verdict: 'approved', summary: '通过', findings: [], confidence: 1 },
  verification: { origin: 'foreman-local-verifier', status: 'skipped', passed: false, commit: 'base', workspaceFingerprint: 'fp', checks: [], startedAt: '', completedAt: '' } }

describe('workflow interaction', () => {
  it('标准与轻量流程必须显式确认跳过验证，严格流程始终拒绝', () => {
    expect(reviewDeliveryBlockers(run)).toContainEqual(expect.stringContaining('明确确认'))
    expect(reviewDeliveryBlockers(run, true)).toEqual([])
    expect(reviewDeliveryBlockers({ ...run, workflow: 'strict' }, true)).toContainEqual(expect.stringContaining('严格流程'))
    const html = renderToStaticMarkup(createElement(ReviewDeliveryGate, { run, accepted: false, busy: false, onAccept() {}, onReverify() {} }))
    expect(html).toContain('type="checkbox"')
    expect(html).toContain('重新验证与审核')
    expect(renderToStaticMarkup(createElement(ReviewDeliveryGate, { run: { ...run, workflow: 'strict' }, accepted: true, busy: false, onAccept() {}, onReverify() {} }))).not.toContain('type="checkbox"')
  })

  it('不能将零检查或失败退出码伪装成通过', () => {
    expect(hasPassedVerification({ ...run.verification!, status: 'passed', passed: true })).toBe(false)
    const check = { command: 'check', exitCode: 1, passed: true, durationMs: 1, output: 'failed' }
    expect(hasPassedVerification({ ...run.verification!, status: 'passed', passed: true, checks: [check] })).toBe(false)
    expect(hasPassedVerification({ ...run.verification!, status: 'passed', passed: true, checks: [{ ...check, exitCode: 0 }] })).toBe(true)
  })

  it('流程选择存入项目草稿，历史草稿默认标准且轻量任务明确略过规划', () => {
    let saved = ''
    const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value }, removeItem: () => { saved = '' } }
    storeTaskDraft(storage, '/repo', { ...emptyTaskDraft(), workflow: 'quick' })
    expect(readTaskDraft(storage, '/repo').workflow).toBe('quick')
    saved = JSON.stringify({ version: 1, title: '旧草稿' })
    expect(readTaskDraft(storage, '/repo').workflow).toBe('standard')
    storeTaskDraft(storage, '/repo', emptyTaskDraft())
    expect(hasDraftContent(readTaskDraft(storage, '/repo'))).toBe(false)
    expect(taskProgress({ ...run, workflow: 'quick' })[0]).toEqual({ label: '略过规划', state: 'skipped' })
    const html = renderToStaticMarkup(createElement(TaskWorkflowPicker, { value: 'strict', onChange() {} }))
    expect(html.match(/<input[^>]+>/g)?.find(input => input.includes('value="strict"'))).toContain('checked=""')
    expect(html).toContain('独立验证通过后交付')
  })
})
