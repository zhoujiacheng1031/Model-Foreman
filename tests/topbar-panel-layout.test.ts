import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()

describe('topbar panel controls', () => {
  it('keeps task creation visible and moves terminal access into the global status bar', async () => {
    const app = await readFile(join(root, 'src', 'renderer', 'src', 'App.tsx'), 'utf8')
    const topbar = app.slice(app.indexOf('<div className="topbar-actions">'), app.indexOf('</header>'))
    const header = app.slice(app.indexOf('<header className="topbar">'), app.indexOf('</header>'))
    expect(header).toContain('sidebar-toggle')
    expect(header).not.toContain('workspace-pill')
    expect(header).not.toContain('header-branch')
    expect(topbar).toContain('topbar-new-task')
    expect(topbar).not.toContain('global-actions')
    expect(topbar).not.toContain('更多操作')
    expect(topbar).not.toContain('topbar-settings')
    expect(topbar).not.toContain('运行环境')
    expect(topbar).not.toContain('topbar-terminal')
    expect(app).toContain('<AppStatusBar')
    expect(app).toContain('onTerminal={() => void openTerminal()}')
    expect(app).toContain('<TaskCommandSidebar')
    expect(app).toContain("changeDocument({ type: 'new' })")
    expect(app).not.toContain('toggleDeliveryInspector')
  })

  it('uses document tabs instead of the floating page locator', async () => {
    const app = await readFile(join(root, 'src', 'renderer', 'src', 'App.tsx'), 'utf8')
    expect(app).toContain('<WorkspaceTabs')
    expect(app).not.toContain('<nav className="workbench-jumpbar"')
    expect(app).not.toContain('className="workbench-inspector"')
  })

  it('removes the task-tree indent line while retaining global run history', async () => {
    const [styles, database] = await Promise.all([
      readFile(join(root, 'src', 'renderer', 'src', 'styles.css'), 'utf8'),
      readFile(join(root, 'src', 'main', 'storage', 'database.ts'), 'utf8')
    ])
    expect(styles).toMatch(/\.project-run-group \.run-list\s*\{[^}]*padding-left:\s*0[^}]*border-left:\s*0/)
    expect(database).toContain('SELECT * FROM runs ORDER BY created_at DESC')
  })

  it('keeps runtime health as the final and bottom-anchored sidebar section', async () => {
    const [app, styles] = await Promise.all([
      readFile(join(root, 'src', 'renderer', 'src', 'App.tsx'), 'utf8'),
      readFile(join(root, 'src', 'renderer', 'src', 'styles.css'), 'utf8')
    ])
    const sidebar = app.slice(app.indexOf('<aside className="sidebar">'), app.indexOf('</aside>'))

    expect(sidebar).not.toContain('secondary-nav')
    expect(sidebar).not.toContain('runtime-health')
    expect(styles).toMatch(/\.runtime-health\s*\{[^}]*margin-top:\s*auto/)
  })
})
