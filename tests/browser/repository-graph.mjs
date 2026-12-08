/** Uses the actual renderer with synthetic IPC data; never starts agents or changes a repository. */
export async function verifyRepositoryGraph(
  page,
  { output, width = 1600, height = 1000, theme = 'light', baseURL = 'http://127.0.0.1:5191' }
) {
  const fs = await import('node:fs/promises'),
    suffix = `${width}-${height}-${theme}`,
    states = []
  await fs.mkdir(output, { recursive: true })
  const viewport = () =>
    page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const prepare = async (fixture) => {
    await viewport()
    await page.goto(
      `${baseURL}/tests/visual-harness.html?scenario=conversation-steering&context-fixture=rich&case=git-${suffix}-${fixture || 'normal'}&git-fixture=${fixture || ''}`
    )
    await page.waitForSelector('button[aria-label="变更"]')
    await page.click(`button[aria-label="${theme === 'light' ? '白天' : '黑夜'}主题"]`)
    await page.click('button[aria-label="变更"]')
    await page.waitForSelector('.repository-page')
  }
  const inspect = async (name) => {
    const state = await page.evaluate(() => {
      const visible = (e) => !!e && !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden'
      const bounds = (e) => {
        const r = e.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom }
      }
      const body = document.documentElement,
        tool = document.querySelector('.conversation-tool'),
        browser = document.querySelector('.git-browser'),
        detail = document.querySelector('.git-detail-pane'),
        list = document.querySelector('.git-history-pane')
      return {
        navigation: [...document.querySelectorAll('.workspace-rail nav button')].map((e) =>
          e.getAttribute('aria-label')
        ),
        documentOverflow: body.scrollWidth > body.clientWidth + 1,
        toolOverflow: tool.scrollWidth > tool.clientWidth + 1,
        graph: browser ? bounds(browser) : null,
        detailVisible: visible(detail),
        listVisible: visible(list),
        header: bounds(document.querySelector('.repository-page>.page-command-bar')),
        alerts: [...document.querySelectorAll('.repository-page [role=alert]')]
          .filter(visible)
          .map((e) => e.textContent),
        rows: document.querySelectorAll('.git-commit-row').length,
        selected: document.querySelector('.git-commit-row[aria-pressed=true]')?.dataset.hash ?? 'local',
        requests: window.repositoryGraphQA.requests
      }
    })
    if (
      state.documentOverflow ||
      state.toolOverflow ||
      state.navigation.includes('文件') ||
      state.navigation.length !== 5 ||
      state.header.height > 125
    )
      throw Error(name + ': ' + JSON.stringify(state))
    if (state.graph && state.graph.width > 850 && (!state.detailVisible || !state.listVisible))
      throw Error(name + ': wide layout lost a pane')
    states.push({ name, ...state })
    return state
  }
  const capture = async (name) => {
    await viewport()
    await page.screenshot({ path: `${output}/${name}-${suffix}.png`, clip: { x: 0, y: 0, width, height } })
  }
  const backIfNeeded = async () => {
    if (
      await page.evaluate(() => {
        const e = document.querySelector('.git-detail-back')
        return !!e && !!e.getClientRects().length
      })
    )
      await page.click('.git-detail-back')
  }
  await prepare()
  await page.waitForSelector('.git-commit-row')
  // The chat remains mounted while the changes page owns the visible pane.
  await page.click('.git-commit-row:first-child')
  await page.waitForSelector('.git-commit-summary h3')
  await page.waitForSelector('.diff-row.added')
  const merge = await page.evaluate(() => ({
    summary: document.querySelector('.git-commit-summary').textContent,
    parents: document.querySelectorAll('.git-parent-link').length,
    paths: [...document.querySelectorAll('.git-file-path')].map((e) => e.textContent)
  }))
  if (
    merge.parents !== 2 ||
    !merge.summary.includes('第一父提交') ||
    !merge.summary.includes('提交者') ||
    !merge.summary.includes('作者') ||
    merge.paths.length !== 2
  )
    throw Error('Commit details incomplete: ' + JSON.stringify(merge))
  await inspect('merge-detail')
  await capture('merge-detail')
  await page.click('.git-changed-files>div:nth-child(2)>button')
  await page.waitForFunction(
    () => document.querySelector('.diff-file-name')?.textContent === 'tests/auth/令牌轮换.test.ts'
  )
  await inspect('selected-file-patch')
  await page.click('.git-parent-link:first-child')
  await page.waitForFunction(() => document.querySelector('.git-commit-summary h3')?.textContent.includes('整理主对话'))
  await inspect('parent-navigation')
  await backIfNeeded()
  await page.selectOption('select[aria-label="筛选提交分支"]', 'refs/heads/feature/token-rotation')
  await page.waitForFunction(() => document.querySelectorAll('.git-commit-row').length === 4)
  await inspect('branch-filter')
  await page.selectOption('select[aria-label="筛选提交分支"]', '')
  await page.waitForFunction(() => document.querySelectorAll('.git-commit-row').length === 6)
  await page.fill('input[aria-label="查找已加载的提交"]', 'Chen')
  await page.press('input[aria-label="查找已加载的提交"]', 'Enter')
  await page.waitForFunction(() => document.querySelector('.git-commit-row.selected.matched'))
  if ((await page.evaluate(() => document.querySelectorAll('.git-commit-row').length)) !== 6)
    throw Error('Search changed graph topology')
  await page.fill('input[aria-label="查找已加载的提交"]', '')
  await page.click('.git-local-row')
  await page.waitForSelector('.git-changed-files h4')
  await page.waitForSelector('.diff-row.added')
  const local = await page.evaluate(() => ({
    groups: [...document.querySelectorAll('.git-changed-files h4')].map((e) => e.textContent),
    files: [...document.querySelectorAll('.git-file-path')].map((e) => e.textContent)
  }))
  if (
    local.groups.join(',') !== '已暂存,未暂存,未跟踪' ||
    local.files.filter((path) => path === 'README.md').length !== 2
  )
    throw Error('Local changes were conflated: ' + JSON.stringify(local))
  await inspect('local-groups')
  await capture('local-groups')
  await page.click('.git-changed-files>div:nth-child(2)>button')
  await page.waitForFunction(() => document.querySelector('.diff-code')?.textContent.includes('unstaged'))
  await page.click('button[aria-label="刷新提交图"]')
  await page.waitForFunction(() => !document.querySelector('button[aria-label="刷新提交图"]').disabled)
  await page.selectOption('select[aria-label="浏览工作区"]', 'visual-run')
  await page.waitForFunction(() => document.querySelector('.git-pane-caption')?.textContent.includes('foreman/token'))
  await inspect('task-scope')
  const scope = await page.evaluate(() =>
    window.repositoryGraphQA.requests.filter((item) => item.runId === 'visual-run')
  )
  if (!scope.some((item) => item.kind === 'history') || !scope.some((item) => item.kind === 'local'))
    throw Error('Task scope was not sent to the backend')
  await page.selectOption('select[aria-label="浏览工作区"]', '')
  await page.waitForFunction(() => document.querySelector('.git-pane-caption')?.textContent.includes('main'))
  await page.click('button[aria-label="主对话"]')
  await page.waitForSelector('textarea[aria-label="给主助手发送消息"]')
  await page.fill('textarea[aria-label="给主助手发送消息"]', '跨页面保留草稿')
  await page.click('button[aria-label="变更"]')
  await page.waitForSelector('.git-commit-row')
  await page.click('button[aria-label="主对话"]')
  if (
    (await page.evaluate(() => document.querySelector('textarea[aria-label="给主助手发送消息"]').value)) !==
    '跨页面保留草稿'
  )
    throw Error('Chat draft lost')
  await prepare('empty')
  await page.waitForFunction(() => document.querySelector('.git-commit-list')?.textContent.includes('还没有提交记录'))
  await inspect('unborn-empty')
  await capture('empty')
  await prepare('nongit')
  await page.waitForFunction(() => document.querySelector('.git-empty h2')?.textContent.includes('尚未连接 Git'))
  await inspect('not-a-repository')
  await prepare('error')
  await page.waitForSelector('.repository-page [role=alert]')
  await inspect('read-error')
  await capture('read-error')
  const result = {
    status: 'passed',
    fixture: true,
    width,
    height,
    theme,
    states,
    checks: [
      'one changes entry',
      'merge metadata and first-parent comparison',
      'per-file patches',
      'parent navigation',
      'branch filter',
      'search preserves topology',
      'staged and unstaged separation',
      'refresh',
      'task scope',
      'chat draft continuity',
      'empty repository',
      'non-Git directory',
      'read error'
    ]
  }
  await fs.writeFile(`${output}/verification-${suffix}.json`, JSON.stringify(result, null, 2))
  return { status: result.status, width, height, theme, states: states.length }
}
