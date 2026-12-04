/** Local fixture verification through the ego-browser Page API. */
export async function verifySettingsLayout(page, { output, width = 1480, height = 940 }) {
  const fs = await import('node:fs/promises')
  const suffix = width <= 900 ? 'narrow' : 'wide'
  const url = `http://127.0.0.1:5188/tests/visual-harness.html?scenario=conversation-steering&case=settings-layout-${suffix}-${Date.now()}`
  await page.goto(url)
  await page.evaluate(({ url, width, height }) => {
    const frame = document.createElement('iframe')
    frame.width = String(width)
    frame.height = String(height)
    frame.style = 'border:0;position:absolute;left:0;top:0'
    frame.src = url + '&frame=1'
    document.body.replaceChildren(frame)
  }, { url, width, height })
  await page.waitForSelector('.workspace-new-chat')
  await page.click('button[aria-label="设置"]')
  await page.waitForSelector('.settings-group-nav')
  const groups = await page.evaluate(() => [...document.querySelector('iframe').contentDocument.querySelectorAll('.settings-group-nav button')].map(e => e.textContent))
  if (groups.length !== 5) throw Error('All settings groups must be available in the main page')
  const states = []
  for (const theme of ['light', 'dark']) {
    await page.click(`button[aria-label="${theme === 'light' ? '白天' : '黑夜'}主题"]`)
    for (let index = 0; index < groups.length; index++) {
      await page.click(`.settings-group-nav button:nth-child(${index + 1})`)
      await page.waitForSelector(`.settings-content[aria-label="${groups[index]}"]`)
      const state = await page.evaluate(() => {
        const d = document.querySelector('iframe').contentDocument
        const page = d.querySelector('.app-settings-page')
        const rect = selector => d.querySelector(selector).getBoundingClientRect()
        const heading = rect('.settings-page-heading'), nav = rect('.settings-group-nav'), content = rect('.settings-content'), section = rect('.settings-content > section')
        return {
          theme: d.documentElement.dataset.theme,
          sidebarGroups: d.querySelectorAll('.ide-sidebar .settings-group-nav,.ide-sidebar-content .ide-task-row,.ide-sidebar-content .workspace-secondary-heading').length,
          documentTabs: d.querySelectorAll('.ide-editor-bar').length,
          currentGroups: d.querySelectorAll('.settings-group-nav [aria-current=page]').length,
          leftEdges: [heading.left, nav.left, content.left, section.left],
          rightEdges: [heading.right, nav.right, content.right, section.right],
          overflow: d.documentElement.scrollWidth > d.documentElement.clientWidth + 1 || page.scrollWidth > page.clientWidth + 1,
          alerts: [...d.querySelectorAll('[role=alert]')].filter(e => e.getClientRects().length).map(e => e.textContent)
        }
      })
      const aligned = edges => Math.max(...edges) - Math.min(...edges) <= 1
      if (state.theme !== theme || state.sidebarGroups || state.documentTabs || state.currentGroups !== 1 || state.overflow || state.alerts.length || !aligned(state.leftEdges) || !aligned(state.rightEdges)) {
        throw Error(`${suffix}/${theme}/${groups[index]}: ${JSON.stringify(state)}`)
      }
      states.push({ group: groups[index], ...state })
      const shot = await page.cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } })
      await fs.writeFile(`${output}/settings-${index}-${theme}-${suffix}.png`, Buffer.from(shot.data, 'base64'))
    }
  }
  // Editing must still reach the save bridge, and survive leaving and reopening settings.
  await page.click('.settings-group-nav button:nth-child(3)')
  await page.fill('#settings-verification input[type=number]', '620')
  await page.waitForFunction(async () => (await document.querySelector('iframe').contentWindow.foreman.getSettings()).verification.timeoutSeconds === 620)
  await page.click('button[aria-label="主对话"]')
  await page.click('button[aria-label="设置"]')
  await page.waitForSelector('#settings-verification input[type=number]')
  const saved = await page.evaluate(() => document.querySelector('iframe').contentDocument.querySelector('#settings-verification input[type=number]').value)
  if (saved !== '620') throw Error('Settings lost their saved value after navigation')
  await page.reload()
  await page.waitForSelector('.workspace-new-chat')
  await page.click('button[aria-label="设置"]')
  await page.click('.settings-group-nav button:nth-child(3)')
  const restored = await page.evaluate(() => document.querySelector('#settings-verification input[type=number]').value)
  if (restored !== '620') throw Error('Saved settings did not survive reload')
  const report = { status: 'passed', fixture: true, width, height, states, saved, restored }
  await fs.writeFile(`${output}/settings-layout-${suffix}.json`, JSON.stringify(report, null, 2))
  return { status: report.status, width, states: states.length, saved, restored }
}
