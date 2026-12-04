import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TaskDocumentHeader } from '../src/renderer/src/task-document'
import { emptyVerificationMessage, verificationStatusLabel } from '../src/renderer/src/verification-commands'
import { RunOverview } from '../src/renderer/src/run-artifacts'
import type { RunSummary } from '../src/shared/contracts'

const base: RunSummary = {id:'task',title:'修复登录状态',objective:'保持接口兼容，修复令牌刷新',workspace:'/repo/demo',status:'completed',createdAt:'2026-12-04T00:00:00Z',updatedAt:'2026-12-04T00:00:00Z'}
const noop = () => {}
const header = (patch: Partial<RunSummary>, running = false) => renderToStaticMarkup(createElement(TaskDocumentHeader,{run:{...base,...patch},running,busy:false,onPause:noop,onResume:noop,onDelivery:noop}))
const overview = (patch: Partial<RunSummary>) => renderToStaticMarkup(createElement(RunOverview,{run:{...base,...patch},onOpenProject:noop,onEvidence:noop,onVerification:noop}))

describe('task document state and readable evidence',()=>{
  it('uses delivery resolution before stale execution flags and never offers resolved-task controls',()=>{
    for (const resolution of ['merged','discarded'] as const) {
      const html=header({resolution,status:'paused'},true)
      expect(html).toContain(resolution==='merged'?'已交付':'已放弃')
      for(const action of ['暂停执行','恢复任务','交付成果'])expect(html).not.toContain(`>${action}</button>`)
    }
  })
  it('offers the next applicable action for open tasks, including legacy records without a resolution',()=>{
    expect(header({})).toContain('交付成果')
    expect(header({status:'implementing'},true)).toContain('暂停执行')
    expect(header({status:'paused'})).toContain('恢复任务')
    expect(header({status:'awaiting_approval'})).toContain('等待规划批准')
    expect(header({status:'failed'})).not.toContain('交付成果')
  })
  it('shows complete readable summaries and actual delivery files for historical records',()=>{
    const summary='可复用的交付说明。'.repeat(35)+'最后一项验收证据仍然可读。'
    const html=overview({implementationReport:{summary,filesChanged:['auth.ts'],commandsRun:[],unresolved:[]}})
    expect(html).toContain(summary)
    expect(html).toContain('auth.ts')
    const historical=overview({resolution:'merged',deliveryEvidence:{commit:'abc',changedFiles:['README.md'],stat:'README.md | 1 +'}})
    expect(historical).toContain('README.md')
    expect(historical).toContain('变更文件')
    expect(historical).not.toContain('计划涉及文件')
  })
  it('separates skipped validation from an approved review and preserves raw history',()=>{
    const html=overview({result:'{"summary":"README 已保存"}',resolution:'merged',reviewDecision:{verdict:'approved',summary:'内容符合目标',findings:[],confidence:.9},verification:{origin:'foreman-local-verifier',status:'skipped',passed:true,checks:[],commit:'abc',workspaceFingerprint:'fp',startedAt:'',completedAt:''}})
    expect(html).toContain('独立验证已跳过')
    expect(html).toContain('审核通过')
    expect(html).not.toContain('独立验证通过')
    expect(html).toContain('查看验证记录')
    expect(html).toContain('打开成果目录')
    expect(html.indexOf('README 已保存')).toBeLessThan(html.indexOf('执行报告（原始数据）'))
  })
  it('keeps requested review changes visible instead of collapsing them into a success badge',()=>{
    const html=overview({reviewDecision:{verdict:'changes_requested',summary:'需要补充并发覆盖',findings:[{title:'并发回归缺失',requiredChange:'增加并发注销测试',severity:'major',evidence:'auth.ts:10 缺少并发覆盖'}],confidence:.9}})
    expect(html).toContain('审核要求修改')
    expect(html).toContain('增加并发注销测试')
    expect(html).toMatch(/<details class="review-details" open=""/)
  })
  it('does not describe a failed or incomplete historical verification record as skipped',()=>{
    const report={origin:'foreman-local-verifier' as const,status:'failed' as const,passed:false,checks:[],commit:'abc',workspaceFingerprint:'fp',startedAt:'',completedAt:''}
    expect(emptyVerificationMessage(report)).toContain('未通过')
    expect(emptyVerificationMessage({...report,status:'passed'})).not.toContain('已跳过')
    expect(emptyVerificationMessage({...report,status:'skipped'})).toContain('已跳过')
    expect((['passed','failed','skipped'] as const).map(verificationStatusLabel)).toEqual(['验证通过','验证未通过','验证已跳过'])
  })

})
