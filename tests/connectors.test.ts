import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ConnectorsView } from '../src/renderer/src/connectors'
import { defaultSettings } from '../src/main/storage/database'
import { mergeConnectorScan } from '../src/renderer/src/model-capabilities'
import { modelReadiness } from '../src/renderer/src/runtime-readiness'
import type { ExecutorCapability, ModelCapabilityScan } from '../src/shared/contracts'

const settings = defaultSettings('/repo')
const capability: ExecutorCapability = { kind: 'claude', installed: true, executable: 'claude', version: '2', authenticated: false, authenticationMessage: 'CLI installed, not logged in' }
const previous: ModelCapabilityScan = { checkedAt: '2026-10-01T00:00:00Z', models: [{kind:'claude',model:'sonnet',roles:[],availability:'available',supportedEfforts:['low'],checks:[],message:'old pass'}] }
const props = {
  onChange() {}, settings, capabilities: [capability], environment: {desktops:[{kind:'claude' as const,installed:true,appName:'Claude',appPath:'/apps/Claude',handoff:'launcher' as const,message:''}],skills:[],scannedAt:''},
  scan: previous, checking: false, checkingKind: null, scanError: '', onSelect() {}, onScan() {}, onRefresh() {}, onDesktop() {}, onWorkflow() {}, onCatalog() {}, customEditor: createElement('div',null,'API 配置表单')
}

describe('connector status ownership', () => {
  it('prioritizes model validation after login and keeps runtime edits inside their own advanced section', () => {
    const html = renderToStaticMarkup(createElement(ConnectorsView, { ...props, kind: 'claude', capabilities: [{ ...capability, authenticated: true }], scan: null }))
    expect(html).toContain('class="primary">选择模型并验证')
    expect(html).toContain('class="quiet-button"><svg')
    expect(html.indexOf('id="cc-models"')).toBeLessThan(html.indexOf('cc-runtime-details'))
    expect(html.indexOf('id="cc-models"')).toBeLessThan(html.indexOf('显示名称与强调色'))
  })
  it('separates installed CLI and Desktop from missing authentication and historical model success', () => {
    const html = renderToStaticMarkup(createElement(ConnectorsView,{...props,kind:'claude'}))
    expect(html).toContain('Claude Code连接器详情')
    expect(html).toContain('连接与账号')
    expect(html).toContain('需要登录')
    expect(html).toContain('运行环境')
    expect(html).toContain('打开桌面客户端')
    expect(html).not.toContain('>上次检测通过</em>')
    expect(html).not.toContain('API 配置表单')
    expect(html).not.toContain('Codex CLI连接器详情')
  })

  it('shows a native authentication check as pending rather than inventing a signed-in state', () => {
    const html = renderToStaticMarkup(createElement(ConnectorsView,{...props,kind:'zcode',capabilities:[{...capability,kind:'zcode',authenticated:undefined}]}))
    expect(html).toContain('待验证')
    expect(html).toContain('Skill 沿用原生客户端设置')
    expect(html).toContain('当前模型')
    expect(html).not.toContain('已登录')
    expect(html).not.toContain('候选模型目录')
  })

  it('opens API configuration inside the same owner without rendering unrelated native diagnostics', () => {
    const html = renderToStaticMarkup(createElement(ConnectorsView,{...props,kind:'custom'}))
    expect(html).toContain('API 配置表单')
    expect(html).not.toContain('连接与账号')
    expect(html).not.toContain('打开桌面客户端')
    expect(html).toContain('已添加的连接器')
  })

  it('shows actionable login and recheck beside a native authentication failure',()=>{
    const scan:ModelCapabilityScan={checkedAt:'2026-11-27',models:[{kind:'cursor',model:'connector-default',roles:[],availability:'unavailable',supportedEfforts:[],message:'authentication required',checks:[]}]}
    const html=renderToStaticMarkup(createElement(ConnectorsView,{...props,kind:'cursor',capabilities:[{...capability,kind:'cursor',authenticated:undefined}],scan}))
    expect(html).toContain('需要登录')
    expect(html).toContain('连接账号')
    expect(html).toContain('复制默认登录命令')
    expect(html).toContain('官方帮助')
    expect(html).toContain('登录后重新检测')
    expect(html).toContain('agent login')
    expect(html).not.toContain('>已登录<')
  })

  it('retains the original timestamps and evidence of connectors outside a targeted scan', () => {
    const next = mergeConnectorScan(previous,{checkedAt:'2026-11-24T00:00:00Z',models:[{kind:'zcode',model:'native-default',roles:[],availability:'available',supportedEfforts:['default'],checks:[],message:'new pass'}]},'zcode')
    expect(next.models).toHaveLength(2)
    expect(next.models.find((model)=>model.kind==='claude')?.checkedAt).toBe(previous.checkedAt)
    expect(next.models.find((model)=>model.kind==='zcode')?.checkedAt).toBe(next.checkedAt)
    const current = {...capability,authenticated:true}
    expect(modelReadiness(settings,[current],next,'claude','sonnet').detail).toContain(new Date(previous.checkedAt).toLocaleString('zh-CN'))
  })
})
