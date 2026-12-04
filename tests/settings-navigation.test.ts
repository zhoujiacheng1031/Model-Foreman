import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AppSettingsView } from '../src/renderer/src/App'
import { defaultSettings } from '../src/main/storage/database'
import { settingsGroups, readRecentWorkspaces } from '../src/renderer/src/settings-navigation'
import { EditorTabs, type EditorTab } from '../src/renderer/src/ide-workspace'

const props = {
  settings: defaultSettings('/repo'), capabilities: [], agentEnvironment: { desktops: [], skills: [], scannedAt: '' },
  onChange: () => {}, onRefreshEnvironment: () => {}, onDesktop: () => {}, onProbeMemory: () => {}, onSetupTencentDb: () => {}, notice: ''
}

describe('settings navigation', () => {
  it('routes connector management to its own page instead of embedding it in settings', () => {
    const html = renderToStaticMarkup(createElement(AppSettingsView, {...props,section:'settings-connectors'}))
    expect(html).toContain('打开连接器页面')
    expect(html).toContain('独立连接器页面管理')
    expect(html).not.toContain('id="settings-connectors"')
    expect(html).not.toContain('Codex CLI连接器详情')
    expect(html).not.toContain('自定义 API 模型')
    expect(html).not.toContain('独立验证门禁默认值')
    expect(html).not.toContain('长期记忆设置')
  })

  it.each([
    ['role-workflow-settings', '并行与成员'],
    ['settings-verification', '固定命令'],
    ['settings-approvals', '最低置信度'],
    ['settings-memory', '记忆 Provider']
  ] as const)('keeps the %s controls reachable without unrelated forms', (section, control) => {
    const html = renderToStaticMarkup(createElement(AppSettingsView, { ...props, section }))
    expect(html.includes(control)).toBe(true)
    expect(html.includes('id="settings-connectors"')).toBe(false)
    expect(html.includes('aria-current="page"')).toBe(true)
    for (const group of settingsGroups) {
      if (group.id !== section) expect(html.includes(`id="${group.id}"`)).toBe(false)
    }
  })

  it('retains recent empty projects, ignoring corrupted history', () => {
    expect(readRecentWorkspaces({ getItem: () => '["/a","/b","/a",null,4]' })).toEqual(['/a', '/b'])
    expect(readRecentWorkspaces({ getItem: () => 'invalid' })).toEqual([])
  })

  it('places all five settings groups inside the settings page with a single current group', () => {
    const html = renderToStaticMarkup(createElement(AppSettingsView, { ...props, section: 'settings-verification' }))
    expect(html).toContain('<h1>设置</h1>')
    expect(html).toContain('<h2>验证门禁</h2>')
    const navigation = html.match(/<nav class="settings-group-nav"[^>]*>(.*?)<\/nav>/)?.[1] ?? ''
    expect(navigation.match(/<button/g)).toHaveLength(5)
    expect(navigation.match(/aria-current="page"/g)).toHaveLength(1)
    expect(navigation).toContain('验证门禁</button>')
  })
})

describe('document tabs', () => {
  const tabs: EditorTab[] = [
    { id: 'draft:one', title: '登录修复', kind: 'task', dirty: true },
    { id: 'file:source:README.md', title: 'README.md', kind: 'file' }
  ]
  const actions = { onSelect: () => {}, onClose: () => {} }

  it.each(['chat', 'runs', 'goals', 'memory', 'scm', 'settings'])('keeps document tabs off the %s page even with open documents', active => {
    expect(renderToStaticMarkup(createElement(EditorTabs, { tabs, active, ...actions }))).toBe('')
  })

  it('omits the tab bar for a single document', () => {
    expect(renderToStaticMarkup(createElement(EditorTabs, { tabs: tabs.slice(0, 1), active: tabs[0].id, ...actions }))).toBe('')
  })

  it('allows multiple actual documents to be selected and closed without a duplicate chat tab', () => {
    const html = renderToStaticMarkup(createElement(EditorTabs, { tabs, active: tabs[1].id, ...actions }))
    expect(html.match(/role="tab"/g)).toHaveLength(2)
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(html).toContain('aria-label="关闭 登录修复"')
    expect(html).toContain('aria-label="关闭 README.md"')
    expect(html).not.toContain('主对话')
  })
})
