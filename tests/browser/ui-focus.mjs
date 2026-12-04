/** Exercise rendered controls, including real keyboard focus, in the local fixture. */
export async function verifyUiFocus(page, { output, width = 1480, height = 940, theme = 'light', baseline = false }) {
  const fs = await import('node:fs/promises')
  const suffix = `${width <= 900 ? 'narrow' : 'wide'}-${theme}`
  const url = `http://127.0.0.1:5188/tests/visual-harness.html?scenario=conversation-steering&case=focus-${suffix}-${Date.now()}&context-fixture=rich`
  await page.goto(url)
  await page.evaluate(({ url, width, height }) => { for(const workspace of ['/workspace/demo','/workspace/secondary'])localStorage.removeItem(`foreman:workspace-documents:v1:${encodeURIComponent(workspace)}`); const frame = document.createElement('iframe'); frame.width = String(width); frame.height = String(height); frame.style = 'border:0;position:absolute;left:0;top:0'; frame.src = url + '&frame=1'; document.body.replaceChildren(frame) }, { url, width, height })
  await page.waitForSelector('.workspace-new-chat')
  await page.click(`button[aria-label="${theme === 'light' ? '白天' : '黑夜'}主题"]`)
  const states = [], violations = []
  const read = fn => page.evaluate(`(${fn.toString()})(document.querySelector('iframe').contentDocument)`)
  const capture = async name => {
    const shot = await page.cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } })
    await fs.writeFile(`${output}/${baseline ? 'before' : 'after'}-${name}-${suffix}.png`, Buffer.from(shot.data, 'base64'))
  }
  const inspect = async (name, ownerSelector, mode = 'control', screenshot = false) => {
    const state = await page.evaluate(({ ownerSelector }) => {
      const d = document.querySelector('iframe').contentDocument, w = d.defaultView, active = d.activeElement
      const describe = e => { const s = w.getComputedStyle(e), r = e.getBoundingClientRect(); return { tag: e.tagName, label: e.getAttribute('aria-label') || e.textContent?.trim().slice(0, 45), rect: { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, outlineWidth: parseFloat(s.outlineWidth), outlineStyle: s.outlineStyle, outlineOffset: parseFloat(s.outlineOffset), radius: s.borderRadius, border: parseFloat(s.borderLeftWidth), shadow: s.boxShadow, background: s.backgroundColor, focusVisible: e.matches(':focus-visible') } }
      const owner = ownerSelector ? d.querySelector(ownerSelector) : active.closest('.readable-select') ?? active
      const viewportOverflow = d.documentElement.scrollWidth > d.documentElement.clientWidth + 1
      const tool = d.querySelector('.conversation-tool'), toolOverflow = tool && tool.scrollWidth > tool.clientWidth + 1
      return { active: describe(active), owner: describe(owner), viewportOverflow, toolOverflow }
    }, { ownerSelector })
    const issues = []
    for (const part of ['active', 'owner']) {
      const item = state[part]
      if (item.outlineWidth > 0 && item.outlineStyle !== 'none' && item.outlineWidth + item.outlineOffset > .1) issues.push(`${part} focus extends ${item.outlineWidth + item.outlineOffset}px outside its bounds`)
    }
    if (mode === 'composite' && (state.active.outlineWidth > 0 || state.active.shadow !== 'none' || state.active.radius !== '0px' || state.active.border > 0)) issues.push('The inner editor draws a second control surface')
    if (mode === 'composite' && !((state.owner.outlineWidth > 0 && state.owner.outlineStyle !== 'none') || state.owner.shadow.includes('inset'))) issues.push('The containing control has no focus indicator')
    if (mode === 'keyboard' && (!state.active.focusVisible || (!state.owner.outlineWidth || state.owner.outlineStyle === 'none'))) issues.push('Keyboard focus is not visible')
    if (mode === 'control' && state.active.focusVisible && (!state.owner.outlineWidth || state.owner.outlineStyle === 'none')) issues.push('The focused field has no visible indicator')
    if (state.viewportOverflow || state.toolOverflow) issues.push('Page or main panel overflows horizontally')
    if (state.owner.rect.x < -1 || state.owner.rect.right > width + 1 || state.owner.rect.y < -1 || state.owner.rect.bottom > height + 1) issues.push('The focused control is outside the viewport')
    states.push({ name, mode, ...state, issues })
    if (issues.length) violations.push({ name, issues })
    if (screenshot) await capture(name)
  }
  const focus = async (name, selector, ownerSelector, mode = 'control', screenshot = false) => { await page.focus(selector); await inspect(name, ownerSelector, mode, screenshot) }

  await focus('sidebar-search', 'input[aria-label="搜索项目或对话"]', '.conversation-search', 'composite', true)
  await page.press('input[aria-label="搜索项目或对话"]', 'Tab'); await inspect('sidebar-navigation-keyboard', undefined, 'keyboard')
  await focus('message-composer', 'textarea[aria-label="给主助手发送消息"]', '.conversation-composer', 'composite')
  await focus('main-model', 'select[aria-label="主助手模型"]')
  await page.click('button[aria-label="添加或打开项目"]'); await page.waitForSelector('.project-switcher')
  await focus('project-search', 'input[aria-label="搜索项目"]', '.project-switcher-search', 'composite', true)
  await page.press('input[aria-label="搜索项目"]', 'Tab'); await inspect('project-row-keyboard', undefined, 'keyboard')
  await page.click('.project-switcher-actions button:nth-child(2)'); await focus('clone-url', 'input[aria-label="GitHub 仓库地址"]')
  await page.press('input[aria-label="GitHub 仓库地址"]', 'Escape')
  await page.click('.statusbar-branch'); await page.waitForSelector('.branch-picker[open]')
  await focus('branch-search', 'input[aria-label="搜索本地分支"]', '.branch-search', 'composite', true)
  await page.press('input[aria-label="搜索本地分支"]', 'Escape')

  await page.click('button[aria-label="任务"]'); await page.waitForSelector('.run-history-page')
  await focus('task-search', '.history-search input', '.history-search', 'composite', true)
  await focus('task-status-filter', '.run-status-filter select')
  await page.click('.ide-side-action'); await page.waitForSelector('#workspace-draft-panel')
  await focus('task-draft-title', '.title-input', undefined, 'control', true)
  await focus('task-draft-objective', '.composer-objective', undefined, 'control')
  await page.click('.ide-sidebar .ide-task-row[title^="安全令牌轮换"]'); await page.waitForSelector('#workspace-run-panel')
  await page.waitForSelector('.approval-dialog[open]')
  await focus('approval-plan', '.approval-dialog[open] textarea >> nth=0', undefined, 'control', true)
  await page.click('loc=role:button[name="缩小到右侧"]')
  await page.click('.ide-task-context summary'); await focus('task-supplement', 'textarea[aria-label="补充任务要求"]', '.run-supplement-composer', 'composite')

  await page.click('button[aria-label="设置"]'); await page.waitForSelector('.settings-content')
  await focus('settings-search', 'input[aria-label="搜索设置分类"]', '.ide-settings-search', 'composite', true)
  await page.click('.settings-group-nav button:nth-child(3)')
  await focus('verification-timeout', '#settings-verification input[type=number]')
  await page.press('#settings-verification input[type=number]', 'Shift+Tab'); await inspect('verification-switch-keyboard', '.toggle-row:nth-child(2)', 'keyboard', true)
  await focus('verification-commands', '#settings-verification textarea')
  await page.click('.settings-group-nav button:nth-child(4)')
  await focus('approval-confidence', '.confidence-field input >> nth=0')
  await page.click('.settings-group-nav button:nth-child(2)')
  await focus('workflow-model', '.role-card label select >> nth=0')
  await page.press('.role-card label select >> nth=0', 'Shift+Tab')
  const radio = await read(d => d.activeElement?.matches('.executor-option input'))
  if (radio) await inspect('executor-radio-keyboard', '.executor-option input:focus + .executor-option-surface', 'keyboard', true)
  await page.click('.role-prompt-editor summary'); await focus('role-prompt', '.role-prompt-editor textarea')
  await page.click('.settings-group-nav button:nth-child(5)')
  await focus('memory-provider', '.memory-settings select')

  await page.click('button[aria-label="长期目标"]'); await page.waitForSelector('.goal-page')
  await page.click('.goal-page .page-command-bar .primary')
  await focus('goal-title', '.goal-composer input >> nth=0', undefined, 'control', true)
  await focus('goal-objective', '.goal-composer textarea >> nth=0')
  await page.click('button[aria-label="记忆治理"]'); await page.waitForSelector('.memory-page')
  await focus('memory-status-filter', '.memory-status-filter select', undefined, 'control', true)
  await page.click('button[aria-label="主对话"]'); await page.waitForSelector('textarea[aria-label="给主助手发送消息"]')
  if(await read(d=>d.querySelector('button[aria-label="上下文摘要"]')?.getAttribute('aria-expanded')==='false'))await page.click('button[aria-label="上下文摘要"]')
  await page.click('.context-view-all'); await page.waitForSelector('.conversation-context-dialog[open]')
  await page.focus('button[aria-label="关闭上下文摘要"]'); await page.press('button[aria-label="关闭上下文摘要"]', 'Tab'); await inspect('context-dialog-keyboard', undefined, 'keyboard', true)
  await page.press('.conversation-context-dialog', 'Escape')

  const report = { status: violations.length ? 'failed' : 'passed', fixture: true, baseline, width, height, theme, states, violations }
  await fs.writeFile(`${output}/${baseline ? 'before' : 'after'}-focus-${suffix}.json`, JSON.stringify(report, null, 2))
  if (!baseline && violations.length) throw Error(JSON.stringify(violations))
  return { status: report.status, width, height, theme, checks: states.length, violations }
}
