import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()

describe('0.4.3 project hierarchy and workflow polish', () => {
  it('keeps the project picker while grouping task commands by state', async () => {
    const app = await readFile(join(root, 'src', 'renderer', 'src', 'App.tsx'), 'utf8')

    expect(app).toContain('sidebarProjects')
    expect(app).toContain('<TaskCommandSidebar')
    expect(app).toContain('onProjects={openProjectMenu}')
    expect(app).toContain('<ProjectSwitcher workspace={settings.workspace}')
    expect(app).toContain('workspace={settings?.workspace')
  })

  it('lets run history filter tasks by project', async () => {
    const app = await readFile(join(root, 'src', 'renderer', 'src', 'App.tsx'), 'utf8')
    const history = app.slice(app.indexOf('function RunHistoryView'), app.indexOf('function GoalView'))

    expect(history).toContain('cross-project-filter')
    expect(history).toContain('visibleRuns')
    expect(history).toContain('workspaceName(run.workspace)')
  })

  it('scopes project knowledge once and keeps provenance in its detail', async () => {
    const app = await readFile(join(root, 'src', 'renderer', 'src', 'App.tsx'), 'utf8')
    const memory = await readFile(join(root, 'src', 'renderer', 'src', 'project-knowledge.tsx'), 'utf8')

    expect(memory).toContain('entry.workspace===workspace')
    expect(memory).toContain('knowledge-layout')
    expect(memory).toContain('knowledge-source-details')
    expect(memory).toContain('<summary>')
  })

  it('uses colored role outlines without top strips or repeated API diagnostics', async () => {
    const [app, styles] = await Promise.all([
      readFile(join(root, 'src', 'renderer', 'src', 'App.tsx'), 'utf8'),
      readFile(join(root, 'src', 'renderer', 'src', 'styles.css'), 'utf8')
    ])
    const workflow = app.slice(app.indexOf('function WorkflowView'), app.indexOf('function AppSettingsView'))

    expect(workflow).toContain('role-model-status')
    expect(workflow).not.toContain('model-preflight')
    expect(workflow).not.toContain('scannedModel.message')
    expect(styles).not.toContain('.role-card::before')
    expect(styles).toMatch(/\.role-planner\s*\{[^}]*border-color:/)
    expect(styles).toMatch(/\.role-implementer\s*\{[^}]*border-color:/)
    expect(styles).toMatch(/\.role-reviewer\s*\{[^}]*border-color:/)
  })
})
