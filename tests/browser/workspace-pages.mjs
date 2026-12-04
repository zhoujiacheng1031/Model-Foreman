/** Redesign acceptance on a local bridge fixture; never starts or approves real work. */
export async function verifyWorkspacePages(page, { output, width = 1480, height = 940, theme = 'light' }) {
  const fs = await import('node:fs/promises'), suffix = `${width}-${theme}`, states = []
  const read = fn => page.evaluate(`(${fn.toString()})(document.querySelector('iframe').contentDocument)`)
  const prepare = async (empty = false) => {
    const url = `http://127.0.0.1:5188/tests/visual-harness.html?scenario=conversation-steering&case=pages-${suffix}-${Date.now()}&brand-readability=1${empty ? '&workspace-pages=empty' : ''}`
    await page.goto(url)
    await page.evaluate(({ url, width, height }) => {
      // Reset only these two local fixture projects, never browser-wide data.
      for (const workspace of ['/workspace/demo', '/workspace/secondary']) localStorage.removeItem(`foreman:workspace-documents:v1:${encodeURIComponent(workspace)}`)
      const f = document.createElement('iframe'); f.width = String(width); f.height = String(height); f.style = 'border:0;position:absolute;left:0;top:0'; f.src = `${url}&frame=1`; document.body.replaceChildren(f)
    }, { url, width, height })
    await page.waitForSelector('.workspace-new-chat')
    await page.click(`button[aria-label="${theme === 'light' ? '白天' : '黑夜'}主题"]`)
  }
  const capture = async name => {
    await read(d => Promise.all(d.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))))
    await read(d => new Promise(resolve => d.defaultView.requestAnimationFrame(() => d.defaultView.requestAnimationFrame(resolve))))
    const state = await read(d => {
      const w = d.defaultView, tool = d.querySelector('.conversation-tool'), surface = tool?.querySelector('.workspace-page'), body = surface?.querySelector('.workspace-page-content'), heading = surface?.querySelector('.page-command-bar>div'), sidebar = d.querySelector('.project-workspace-sidebar'), footer = sidebar.querySelector('.workspace-sidebar-footer').getBoundingClientRect()
      const panel = selector => [...d.querySelectorAll(selector)].filter(e => e.getClientRects().length).map(e => { const s = w.getComputedStyle(e); return { radius: parseFloat(s.borderTopLeftRadius), blur: s.backdropFilter } })
      return {
        page: surface?.className, brandHeaders: sidebar.querySelectorAll('.workspace-sidebar-brand,.foreman-brand,.command-brand').length,
        robots: d.querySelectorAll('.lucide-bot,.lucide-cat').length, newChatTop: sidebar.querySelector('.workspace-new-chat').getBoundingClientRect().top,
        headingFont: heading ? parseFloat(w.getComputedStyle(heading.querySelector('b')).fontSize) : undefined,
        headingAligned: !body || !heading || Math.abs(heading.getBoundingClientRect().left - body.getBoundingClientRect().left - parseFloat(w.getComputedStyle(body).paddingLeft)) <= 1,
        overflow: d.documentElement.scrollWidth > d.documentElement.clientWidth + 1 || !!tool && tool.scrollWidth > tool.clientWidth + 1 || !!surface && surface.scrollWidth > surface.clientWidth + 1,
        footerVisible: footer.bottom <= w.innerHeight, panels: panel('.workspace-page .goal-detail,.workspace-page .memory-card,.workspace-page .run-history-list'),
        errors: w.workflowQA.errors
      }
    })
    if (state.brandHeaders || state.robots || state.newChatTop > 90 || state.overflow || !state.footerVisible || !state.headingAligned || state.headingFont && state.headingFont < 22 || state.panels.some(p => p.radius > 10 || p.blur !== 'none') || state.errors.length) throw Error(`${name}: ${JSON.stringify(state)}`)
    states.push({ name, ...state })
    const shot = await page.cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } })
    await fs.writeFile(`${output}/${name}-${suffix}.png`, Buffer.from(shot.data, 'base64'))
  }
  await prepare()
  await page.click('.workspace-new-chat'); await page.waitForSelector('.conversation-welcome .foreman-cat')
  await page.fill('textarea[aria-label="给主助手发送消息"]', `保留对话草稿 ${suffix}`)
  await capture('01-new-cat')
  await page.click('button[aria-label="任务"]'); await page.waitForSelector('.run-history-row')
  if ((await read(d => d.querySelectorAll('.run-history-row').length)) !== 4) throw Error('Missing task records')
  await capture('02-tasks')
  await page.fill('input[aria-label="搜索任务"]', 'Codex 功能'); await page.waitForFunction(() => document.querySelector('iframe').contentDocument.querySelectorAll('.run-history-row').length === 1)
  await capture('03-task-filter')
  await page.fill('input[aria-label="搜索任务"]', '没有这条任务'); await page.waitForSelector('.run-history-list .memory-empty')
  await capture('04-task-no-match'); await page.click('.run-history-list .memory-empty button')
  await page.waitForSelector('.run-history-row')
  await page.click('.run-history-open[title^="打开 写一个"]'); await page.waitForSelector('#workspace-run-panel')
  await capture('05-task-document')
  const tabs = await read(d => [...d.querySelectorAll('.run-detail-tabs button')].map(e => e.textContent))
  for (let i = 0; i < tabs.length; i++) { await page.click(`.run-detail-tabs button:nth-child(${i + 1})`); await capture(`06-task-panel-${i + 1}`) }
  await page.click('button[aria-label="任务"]'); await page.waitForSelector('.run-history-page'); await page.click('.ide-side-action'); await page.waitForSelector('#workspace-draft-panel')
  await page.fill('.title-input', `独立任务草稿 ${suffix}`); await page.fill('.composer-objective', '保留功能与审批流程，检查新版布局。')
  await capture('07-task-draft')
  await page.click('button[aria-label="长期目标"]'); await page.waitForSelector('.goal-page')
  await page.click('.ide-sidebar-content .ide-task-row'); await page.waitForSelector('.goal-stage-progress progress')
  const progress = await read(d => ({ max: d.querySelector('.goal-stage-progress progress').max, criteria: d.querySelectorAll('.goal-success-criteria li').length }))
  if (progress.max < 1 || progress.criteria < 1) throw Error('Goal brief or progress was lost')
  await capture('08-goal-stages')
  await page.click('.goal-page>.page-command-bar button'); await page.waitForSelector('.goal-composer')
  if (!(await read(d => d.querySelector('.goal-controls .primary').disabled))) throw Error('Empty goal creation is enabled')
  await capture('09-goal-create')
  await page.click('button[aria-label="记忆治理"]'); await page.waitForSelector('.memory-page')
  await page.selectOption('.memory-status-filter select', 'all'); await page.waitForSelector('.memory-card')
  await capture('10-memory')
  await page.selectOption('.memory-status-filter select', 'stale'); await page.waitForFunction(() => document.querySelector('iframe').contentDocument.querySelector('.memory-card h2')?.textContent.includes('发布步骤'))
  await capture('11-memory-filter')
  await page.selectOption('.memory-status-filter select', 'candidate'); await page.waitForSelector('.memory-approve-button')
  await page.click('.memory-approve-button'); await page.waitForSelector('dialog.memory-dialog[open]')
  await capture('12-memory-preview'); await page.click('button[aria-label="关闭记忆预览"]')
  await page.click('button[aria-label="资源管理器"]'); await page.waitForSelector('.ide-tree-row[title="src"]'); await page.click('.ide-tree-row[title="src"]'); await page.click('.ide-tree-row[title="src/main.ts"]'); await page.waitForSelector('.ide-file-editor pre[aria-label="文件内容 src/main.ts"]')
  await capture('13-file')
  await page.click('button[aria-label="源代码管理"]'); await page.waitForSelector('.ide-scm-page .diff-panel,.ide-scm-page .diff-empty')
  await capture('14-changes')
  await page.click('button[aria-label="主对话"]'); await page.waitForSelector('.conversation-welcome .foreman-cat')
  if ((await read(d => d.querySelector('textarea[aria-label="给主助手发送消息"]').value)) !== `保留对话草稿 ${suffix}`) throw Error('Navigation lost the chat draft')
  await prepare(true)
  for (const [label, selector, name] of [['任务', '.run-history-page', '15-empty-tasks'], ['长期目标', '.goal-page', '16-empty-goals'], ['记忆治理', '.memory-page', '17-empty-memory']]) { await page.click(`button[aria-label="${label}"]`); await page.waitForSelector(`${selector} .memory-empty`); await capture(name) }
  const report = { status: 'passed', fixture: true, width, height, theme, states, functionalChecks: ['task search and reset', 'task documents and panels', 'independent draft', 'goal stages and form validation', 'memory filtering and preview', 'file tree and changes', 'chat draft preserved', 'empty pages'] }
  await fs.writeFile(`${output}/workspace-pages-${suffix}.json`, JSON.stringify(report, null, 2))
  return { status: report.status, width, theme, states: states.length }
}
