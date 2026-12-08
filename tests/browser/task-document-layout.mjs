/** Real-renderer geometry checks for task scrolling; the IPC and records are synthetic. */
export async function verifyTaskDocumentLayout(page, { output, width, height, theme = 'light', events = 'long', state = 'delivered', base = 'http://127.0.0.1:5191' }) {
  const fs = await import('node:fs/promises')
  const name = `${width}x${height}-${theme}-${state}-${events}`
  await fs.mkdir(output, { recursive: true })
  await page.goto(`${base}/tests/visual-harness.html?scenario=conversation&context-fixture=rich&case=task-layout-${name}&task-state=${state}&task-long=1&task-events=${events}`)
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await page.waitForSelector('.conversation-task')
  await page.click(`button[aria-label="${theme === 'light' ? '白天' : '黑夜'}主题"]`)
  await page.click('loc=role:button[name="任务详情与交付"]')
  await page.waitForSelector('.task-document-panel')
  const results = []
  for (const tab of ['日志', '交付', '概览', '计划', '变更', '验证', '资源']) {
    await page.click(`loc=role:tab[name="${tab}"]`)
    const initialScroll = await page.evaluate(() => document.querySelector('.task-document-panel').scrollTop)
    if (tab === '日志' && events === 'model') {
      await page.click('loc=role:tab[name="全部事件"]')
      await page.click('button[aria-label="展开模型输出"]')
      await page.waitForSelector('.model-output-card pre')
    }
    const result = await page.evaluate(async ({ tab, initialScroll }) => {
      const panel = document.querySelector('.task-document-panel')
      const navigation = document.querySelector('.task-document-navigation')
      const initialNavTop = navigation.getBoundingClientRect().top
      panel.scrollTop = panel.scrollHeight
      await new Promise(resolve => requestAnimationFrame(resolve))
      const rect = element => element.getBoundingClientRect()
      const task = rect(document.querySelector('.task-document'))
      const workspace = rect(document.querySelector('.document-workbench'))
      const content = rect(panel), nav = rect(navigation), status = rect(document.querySelector('.app-statusbar'))
      const last = panel.querySelector('.event-timeline-item:last-child')
      const guide = panel.querySelector('.repository-publish-guide'), note = panel.querySelector('.repository-auto-note')
      const ancestors = []
      for (let ancestor = panel.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor.scrollTop) ancestors.push({ className: ancestor.className, scrollTop: ancestor.scrollTop })
      }
      return { tab, initialScroll, initialNavTop, navTop: nav.top, navBottom: nav.bottom, panelTop: content.top, panelBottom: content.bottom,
        taskWidth: task.width, workspaceWidth: workspace.width, taskCenter: (task.left + task.right) / 2, workspaceCenter: (workspace.left + workspace.right) / 2,
        statusTop: status.top, horizontalOverflow: panel.scrollWidth > panel.clientWidth + 1,
        hasScroll: panel.scrollHeight > panel.clientHeight + 1, outerScrolls: ancestors,
        endGap: last ? content.bottom - rect(last).bottom : null,
        lastLog: last?.textContent, noteWidth: note ? rect(note).width : null, guideInnerWidth: guide?.clientWidth,
        repeatedSourceStatus: tab === '交付' && /项本地改动/.test(panel.textContent),
        globalBranch: document.querySelector('.statusbar-branch')?.textContent,
        footerVisible: !document.querySelector('.task-document-footer') || rect(document.querySelector('.task-document-footer')).bottom <= status.top + 1 }
    }, { tab, initialScroll })
    if (result.horizontalOverflow || result.outerScrolls.length || result.initialScroll > 1 || !result.footerVisible) throw Error(`Scroll ownership: ${JSON.stringify(result)}`)
    if (Math.abs(result.taskWidth - result.workspaceWidth) > 1 || Math.abs(result.taskCenter - result.workspaceCenter) > 1) throw Error(`Task width and centering: ${JSON.stringify(result)}`)
    if (Math.abs(result.initialNavTop - result.navTop) > 1 || result.navTop < 0 || result.navBottom > result.panelTop + 1 || result.panelBottom > result.statusTop + 1) throw Error(`Fixed navigation: ${JSON.stringify(result)}`)
    if (result.tab === '日志' && result.hasScroll && (result.endGap < 16 || result.endGap > 28)) throw Error(`Log end clipped or overpadded: ${JSON.stringify(result)}`)
    if (result.tab === '交付' && (result.repeatedSourceStatus || !result.globalBranch || Math.abs(result.noteWidth - result.guideInnerWidth) > 1)) throw Error(`Delivery status and note: ${JSON.stringify(result)}`)
    results.push(result)
    if (tab === '日志' || tab === '交付') await page.screenshot({ path: `${output}/${name}-${tab === '日志' ? 'logs' : 'delivery'}.png`, clip: { x: 0, y: 0, width, height } })
  }
  const report = { status: 'passed', width, height, theme, events, state, fixture: true, results }
  await fs.writeFile(`${output}/${name}.json`, JSON.stringify(report, null, 2))
  return { status: report.status, width, height, theme, events, state, tabs: results.length }
}
