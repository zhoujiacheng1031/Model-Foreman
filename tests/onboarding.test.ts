import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ForemanDatabase, defaultSettings } from '../src/main/storage/database'
import { appSettingsSchema, validated } from '../src/main/validation'
import { connectionVerified, finishOnboarding, initialConnection, suggestedConnector } from '../src/renderer/src/onboarding-state'
import { Onboarding } from '../src/renderer/src/onboarding'
import type { ModelRuntimeStatus } from '../src/shared/contracts'

const settings = () => defaultSettings('/repo')
const choice = initialConnection(settings(), 'antigravity')
const success: ModelRuntimeStatus = { kind: 'antigravity', model: 'connector-default', effort: 'default', available: true, category: 'ready', message: '连接通过', checkedAt: new Date().toISOString(), cached: false }

describe('first-run connection setup', () => {
  it('starts new installations in setup and preserves the completed marker across database reads', () => {
    const db = new ForemanDatabase(':memory:', '/repo')
    expect(db.getSettings().onboarding?.status).toBe('pending')
    const finished = finishOnboarding(db.getSettings(), choice, success, true)
    db.saveSettings(validated(appSettingsSchema, finished))
    expect(db.getSettings()).toMatchObject({ onboarding: { version: 1, status: 'completed', primaryConnector: 'antigravity' }, roles: { planner: choice, implementer: choice, reviewer: choice } })
  })

  it('does not interrupt an existing installation that predates onboarding', () => {
    const db = new ForemanDatabase(':memory:', '/repo'), legacy = settings()
    delete legacy.onboarding
    legacy.roles.reviewer.prompt = '保留已有审核要求'
    db.saveSettings(legacy)
    expect(db.getSettings().onboarding?.status).toBe('skipped')
    expect(db.getSettings().roles.reviewer.prompt).toBe('保留已有审核要求')
  })

  it('suggests an authenticated client before one that is merely installed', () => {
    expect(suggestedConnector(settings(), [{ kind: 'codex', installed: true, authenticated: false, executable: 'codex', version: 'test', authenticationMessage: '未登录' }, { kind: 'antigravity', installed: true, authenticated: true, executable: 'agy', version: 'test', authenticationMessage: '已登录' }])).toBe('antigravity')
    expect(suggestedConnector(settings(), [])).toBe('codex')
  })

  it('starts fresh setup with a discovered model while keeping saved role assignments unchanged',()=>{
    const current=settings(),original=current.roles.planner
    current.models.codex.push({id:'native-discovered',label:'Native discovered',efforts:['high'],source:'discovered'})
    expect(initialConnection(current,'codex')).toMatchObject({model:'native-discovered',effort:'high'})
    expect(current.roles.planner).toBe(original)
  })
  it('suggests a connected native client before a previously logged-in client whose protocol is failing',()=>{
    expect(suggestedConnector(settings(),[{kind:'codex',installed:true,authenticated:true,executable:'codex',version:'test',authenticationMessage:'',connection:{transport:'app-server',state:'error',models:[],authMethods:[],message:'重试连接',checkedAt:''}},{kind:'antigravity',installed:true,authenticated:true,executable:'agy',version:'test',authenticationMessage:'',connection:{transport:'acp',state:'connected',models:[],authMethods:[],message:'已连接',checkedAt:''}}])).toBe('antigravity')
  })

  it('cannot complete based on installation, an old model choice, a failed check or another effort', () => {
    expect(connectionVerified(choice)).toBe(false)
    for (const status of [{ ...success, available: false }, { ...success, model: 'other' }, { ...success, effort: 'high' as const }]) {
      expect(connectionVerified(choice, status)).toBe(false)
      expect(() => finishOnboarding(settings(), choice, status, true)).toThrow('请先连接')
    }
  })

  it('uses only the verified native model for each role and retains role-specific prompts', () => {
    const before = settings()
    before.roles.planner.skills = ['/old-client-skill']
    const next = finishOnboarding(before, choice, success, true)
    expect(next.roles.planner).toMatchObject({ ...choice, prompt: before.roles.planner.prompt, skillMode: 'auto', skills: [] })
    expect(next.roles.reviewer.prompt).toBe(before.roles.reviewer.prompt)
    expect(next.execution).toEqual({ maxParallelAgents: 1, agents: [] })
    expect(validated(appSettingsSchema, next).roles.implementer).toMatchObject(choice)
    expect(next.onboarding?.completedAt).toBeTruthy()
  })

  it('allows skipping or retaining an existing role combination without assigning an unverified model', () => {
    const before = settings()
    expect(finishOnboarding(before, undefined, undefined, true, true)).toMatchObject({ onboarding: { status: 'skipped' }, roles: before.roles })
    expect(finishOnboarding(before, choice, success, false)).toMatchObject({ onboarding: { status: 'completed' }, roles: before.roles })
  })

  it('rejects invalid onboarding versions and connector names at the save boundary', () => {
    expect(() => validated(appSettingsSchema, { ...settings(), onboarding: { version: 2, status: 'completed' } })).toThrow()
    expect(() => validated(appSettingsSchema, { ...settings(), onboarding: { version: 1, status: 'completed', primaryConnector: '__proto__' } })).toThrow()
  })

  it('shows actual missing-client guidance and keeps the next step disabled until verification', () => {
    const html = renderToStaticMarkup(createElement(Onboarding, { settings: settings(), capabilities: [], environment: { desktops: [], skills: [], scannedAt: '' }, scanning: false, scanError: '', onRefresh: async () => {}, onFinish: async () => {}, theme: 'light', onTheme: () => {}, themeSaved: true }))
    expect(html).toContain('先连接你的 AI 客户端')
    expect(html).toContain('连接 Antigravity')
    expect(html).toContain('安装说明')
    expect(html).not.toContain('连接通过')
    expect(html).toMatch(/disabled=""[^>]*>下一步/)
    expect(html).toContain('稍后配置')
  })

  it('does not color a failed native connection as ready even when an account was previously identified',()=>{
    const html=renderToStaticMarkup(createElement(Onboarding,{settings:settings(),capabilities:[{kind:'codex',installed:true,authenticated:true,executable:'codex',version:'test',authenticationMessage:'',connection:{transport:'app-server',state:'error',models:[],authMethods:[],message:'原生连接需重试',checkedAt:''}}],environment:{desktops:[],skills:[],scannedAt:''},scanning:false,scanError:'',onRefresh:async()=>{},onFinish:async()=>{},theme:'light',onTheme:()=>{},themeSaved:true}))
    expect(html).toContain('class="onboarding-state">连接待重试')
    expect(html).toContain('账号已识别，连接待重试')
  })
})
