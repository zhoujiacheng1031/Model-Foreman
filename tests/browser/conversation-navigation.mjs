/** Conversation/task continuity after consolidating repository inspection into Changes. */
export async function verifyConversationNavigation(
  page,
  { output, width = 1480, height = 940, baseURL = 'http://127.0.0.1:5191' }
) {
  const fs = await import('node:fs/promises'),
    states = [],
    suffix = `${width}-${height}`
  await fs.mkdir(output, { recursive: true })
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await page.goto(
    `${baseURL}/tests/visual-harness.html?scenario=conversation-steering&case=navigation-${suffix}-${Date.now()}&context-fixture=rich`
  )
  await page.waitForSelector('textarea[aria-label="给主助手发送消息"]')
  await page.evaluate(() => {
    window.navigationQA = {
      chat: document.querySelector('.conversation-main'),
      input: document.querySelector('textarea[aria-label="给主助手发送消息"]')
    }
  })
  const draft = `导航草稿 ${suffix}`
  await page.fill('textarea[aria-label="给主助手发送消息"]', draft)
  await page.selectOption('select[aria-label="对话模式"]', 'discuss')
  const inspect = async (name) => {
    const state = await page.evaluate(() => ({
      active: document.querySelector('.workspace-rail [aria-current=page]')?.getAttribute('aria-label'),
      sameChat: window.navigationQA.chat === document.querySelector('.conversation-main'),
      sameInput: window.navigationQA.input === document.querySelector('textarea[aria-label="给主助手发送消息"]'),
      draft: document.querySelector('textarea[aria-label="给主助手发送消息"]').value,
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      tabs: [...document.querySelectorAll('.ide-editor-tabs [role=tab]')].map((e) => ({
        id: e.id,
        title: e.textContent
      })),
      filePage: !!document.querySelector('.workspace-file-layout,.ide-file-editor')
    }))
    if (!state.sameChat || !state.sameInput || state.draft !== draft || state.overflow || state.filePage)
      throw Error(name + ': ' + JSON.stringify(state))
    states.push({ name, ...state })
    return state
  }
  for (const [label, selector] of [
    ['任务', '.run-history-page'],
    ['变更', '.git-commit-list'],
    ['目标', '.goal-page'],
    ['记忆', '.knowledge-page'],
    ['设置', '.settings-content'],
    ['主对话', '.conversation-main:not([hidden])']
  ]) {
    await page.click(`button[aria-label="${label}"]`)
    await page.waitForSelector(selector)
    const state = await inspect(label)
    if (state.active !== label) throw Error('Navigation mismatch: ' + label)
  }
  await page.click('button[aria-label="任务"]')
  await page.waitForSelector('.run-history-page')
  await page.click('.run-history-page>.page-command-bar .primary')
  await page.waitForSelector('#workspace-draft-panel')
  await page.fill('.title-input', `保留的任务草稿 ${suffix}`)
  await page.fill('.composer-objective', '检查 Git 变更时保留任务与对话。')
  await inspect('task-draft')
  await page.click('button[aria-label="变更"]')
  await page.waitForSelector('.git-commit-row')
  await page.selectOption('select[aria-label="浏览工作区"]', 'visual-run')
  await page.waitForFunction(() => document.querySelector('.git-pane-caption')?.textContent.includes('foreman/token'))
  await page.click('.repository-page>.page-command-bar button')
  await page.waitForSelector('#workspace-run-panel')
  await inspect('return-to-task')
  const tabs = await page.evaluate(() =>
      [...document.querySelectorAll('.ide-editor-tabs [role=tab]')].map((e) => ({ id: e.id, title: e.textContent }))
    ),
    draftTab = tabs.find((tab) => tab.title.includes(`保留的任务草稿 ${suffix}`))
  if (!draftTab || tabs.length < 2 || tabs.some((tab) => tab.id.includes('file:')))
    throw Error('Task documents were lost or mixed with file tabs')
  await page.click(`button[id="${draftTab.id}"]`)
  await page.waitForSelector('#workspace-draft-panel')
  await inspect('restore-task-draft')
  await page.click('button[aria-label="主对话"]')
  await page.waitForSelector('.conversation-main:not([hidden])')
  await inspect('restore-chat')
  if ((await page.evaluate(() => document.querySelector('select[aria-label="对话模式"]').value)) !== 'discuss')
    throw Error('Conversation mode lost')
  if (await page.evaluate(() => !!document.querySelector('button[aria-label="展开侧边栏"]')))
    await page.click('button[aria-label="展开侧边栏"]')
  await page.click('.workspace-project-name[title="/workspace/secondary"]')
  await page.waitForFunction(() => document.querySelector('.statusbar-branch')?.textContent.includes('develop'))
  await page.click('button[aria-label="变更"]')
  await page.waitForFunction(() => document.querySelector('.git-pane-caption')?.textContent.includes('develop'))
  const scope = await page.evaluate(() => ({
    scope: document.querySelector('select[aria-label="浏览工作区"]').value,
    requests: window.repositoryGraphQA.requests.filter((item) => item.workspace === '/workspace/secondary')
  }))
  if (scope.scope || !scope.requests.some((item) => item.kind === 'history' && !item.runId))
    throw Error('New project inherited old task scope')
  await page.screenshot({ path: `${output}/navigation-${suffix}.png`, clip: { x: 0, y: 0, width, height } })
  const report = { status: 'passed', fixture: true, width, height, states, scope, taskDocuments: tabs }
  await fs.writeFile(`${output}/navigation-${suffix}.json`, JSON.stringify(report, null, 2))
  return { status: 'passed', width, height, states: states.length }
}
