/** Local UI fixtures only: no model requests, login or client updates. */
export async function verifyBrandReadability(page, { output, width = 1480, height = 940, theme = 'light' }) {
  const fs = await import('node:fs/promises'), suffix = `${width}-${theme}`, states = []
  const url = `http://127.0.0.1:5188/tests/visual-harness.html?scenario=conversation-steering&case=brand-${suffix}-${Date.now()}&brand-readability=1`
  const read = fn => page.evaluate(`(${fn.toString()})(document.querySelector('iframe').contentDocument)`)
  await page.goto(url)
  await page.evaluate(({ url, width, height }) => {
    const frame = document.createElement('iframe')
    frame.width = String(width); frame.height = String(height)
    frame.style = 'border:0;position:absolute;left:0;top:0'; frame.src = `${url}&frame=1`
    document.body.replaceChildren(frame)
  }, { url, width, height })
  await page.waitForSelector('.workspace-new-chat')
  await page.click(`button[aria-label="${theme === 'light' ? '白天' : '黑夜'}主题"]`)
  const capture = async name => {
    await read(d => Promise.all(d.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))))
    await read(d => new Promise(resolve => d.defaultView.requestAnimationFrame(() => d.defaultView.requestAnimationFrame(resolve))))
    const state = await read(d => {
      const w = d.defaultView, sidebar = d.querySelector('.project-workspace-sidebar'), brand = sidebar.querySelector('.workspace-sidebar-brand,.foreman-brand,.command-brand')
      const size = selector => [...sidebar.querySelectorAll(selector)].map(e => ({ text: e.textContent.trim(), font: parseFloat(w.getComputedStyle(e).fontSize), height: e.getBoundingClientRect().height }))
      const footer = sidebar.querySelector('.workspace-sidebar-footer').getBoundingClientRect()
      return {
        brandingRemoved: !brand, newChatTop: sidebar.querySelector('.workspace-new-chat').getBoundingClientRect().top,
        robots: d.querySelectorAll('svg.lucide-bot').length,
        navigation: size('.workspace-navigation button'), headings: size('.ide-section-heading b'),
        titles: size('.ide-task-row b'), captions: size('.ide-task-row small,.ide-section-heading small'),
        empty: size('.ide-side-empty'),
        horizontalOverflow: d.documentElement.scrollWidth > d.documentElement.clientWidth + 1 || sidebar.scrollWidth > sidebar.clientWidth + 1 || sidebar.querySelector('.ide-sidebar-content').scrollWidth > sidebar.clientWidth + 1,
        footerVisible: footer.top >= 0 && footer.bottom <= w.innerHeight,
        errors: w.workflowQA.errors
      }
    })
    if (!state.brandingRemoved || state.newChatTop > 90 || state.robots || state.horizontalOverflow || !state.footerVisible || state.errors.length) throw Error(`${name}: ${JSON.stringify(state)}`)
    if (state.navigation.some(e => e.font < 14) || state.headings.some(e => e.font < 13) || state.titles.some(e => e.font < 14 || e.height > 43) || state.captions.some(e => e.font < 12) || state.empty.some(e => e.font < 13)) throw Error(`Sidebar text is too small or a title escaped its row: ${JSON.stringify(state)}`)
    states.push({ name, ...state })
    const shot = await page.cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } })
    await fs.writeFile(`${output}/${name}-${suffix}.png`, Buffer.from(shot.data, 'base64'))
  }
  await page.click('.workspace-new-chat')
  await page.waitForSelector('.conversation-welcome .foreman-cat')
  const welcome = await read(d => ({ cats: d.querySelectorAll('.conversation-heading .foreman-cat,.conversation-welcome .foreman-cat').length, heroSize: d.querySelector('.conversation-welcome .foreman-cat').getBoundingClientRect().height }))
  if (welcome.cats !== 2 || welcome.heroSize < 64) throw Error('The main assistant does not use the cat identity')
  await capture('01-cat-welcome')
  await page.click('button[aria-label="任务"]')
  await page.waitForSelector('.ide-task-row')
  if ((await read(d => d.querySelectorAll('.ide-task-row').length)) !== 4) throw Error('Missing task group fixtures')
  await capture('02-readable-tasks')
  await page.focus('.ide-side-group:last-child .ide-task-row')
  await page.press('.ide-side-group:last-child .ide-task-row', 'Tab')
  await capture('03-history-scroll')
  await page.click('button[aria-label="长期目标"]')
  await page.waitForSelector('.goal-page,.goals-page')
  await capture('04-readable-goals')
  await page.click('button[aria-label="记忆治理"]')
  await page.waitForSelector('.memory-page')
  await capture('05-readable-memory')
  await page.click('button[aria-label="设置"]')
  await page.waitForSelector('.settings-group-nav')
  await page.click('.settings-group-nav button:nth-child(2)')
  await page.click('button[aria-label="配置规划者"]')
  await page.waitForFunction(() => !!document.querySelector('iframe').contentDocument.querySelector('.role-card-head .foreman-cat'))
  await capture('06-cat-roles')
  await page.click('button[aria-label="主对话"]')
  await page.waitForSelector('.conversation-welcome .foreman-cat')
  const report = { status: 'passed', fixture: true, width, height, theme, welcome, states }
  await fs.writeFile(`${output}/brand-readability-${suffix}.json`, JSON.stringify(report, null, 2))
  return { status: report.status, width, theme, states: states.length }
}
