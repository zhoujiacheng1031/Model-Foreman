/** Render real native selections, long labels and semantic actions in an isolated fixture. */
export async function verifyUiEmphasis(page, { output, width = 1480, height = 940, theme = 'light' }) {
  const fs = await import('node:fs/promises'), states = []
  const suffix = `${width}-${theme}`, url = `http://127.0.0.1:5188/tests/visual-harness.html?scenario=conversation-steering&case=emphasis-${suffix}-${Date.now()}`
  await page.goto(url)
  await page.evaluate(({ url, width, height }) => { const f = document.createElement('iframe'); f.width = String(width); f.height = String(height); f.style = 'border:0;position:absolute;left:0;top:0'; f.src = url + '&frame=1'; document.body.replaceChildren(f) }, { url, width, height })
  await page.waitForSelector('.workspace-new-chat')
  const read = fn => page.evaluate(`(${fn.toString()})(document.querySelector('iframe').contentDocument)`)
  await read(async d => {
    const w = d.defaultView, s = await w.foreman.getSettings(), base = s.models.claude[0]
    s.models.claude = [
      { ...base, id: 'opus', label: 'Claude Opus 4.6 · 团队共享订阅 · 长上下文与复杂任务优先使用的模型', efforts: ['low', 'medium', 'high'] },
      { ...base, id: 'sonnet', label: 'Claude Sonnet 4.6 · 日常开发与代码审核', efforts: ['low', 'medium', 'high'] }
    ]
    for (const kind of ['opencode', 'gemini', 'antigravity', 'cursor', 'zcode']) s.models[kind] ??= [{ id: 'connector-default', label: `${kind} 当前模型（原生配置）`, efforts: ['default'], source: 'builtin' }]
    s.execution = { maxParallelAgents: 3, agents: [{ ...s.roles.implementer, executor: 'claude', model: 'opus', effort: 'low' }, { ...s.roles.implementer }] }
    await w.foreman.saveSettings(s)
    const f = d.defaultView.frameElement; f.dataset.reloading = 'true'; f.onload = () => { delete f.dataset.reloading }; w.location.reload()
  })
  await page.waitForFunction(() => document.querySelector('iframe')?.dataset.reloading !== 'true')
  await page.waitForSelector('.workspace-new-chat')
  await page.click(`button[aria-label="${theme === 'light' ? '白天' : '黑夜'}主题"]`)
  await page.click('button[aria-label="设置"]'); await page.click('.settings-group-nav button:nth-child(2)'); await page.click('.workflow-editor-nav button:nth-child(3)')
  await page.waitForSelector('.parallel-agent-config:nth-child(2)')
  const settle = () => read(d => Promise.all(d.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))))
  const inspect = async name => {
    await settle()
    const result = await read(d => {
      const w = d.defaultView, rect = e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
      const token = name => { const e = d.createElement('i'); e.style.color = `var(${name})`; d.body.append(e); const value = w.getComputedStyle(e).color; e.remove(); return value }
      const color = e => { const s = w.getComputedStyle(e); return { text: s.color, background: s.backgroundColor, border: s.borderColor } }
      return {
        overflow: d.documentElement.scrollWidth > d.documentElement.clientWidth + 1 || d.querySelector('.app-settings-page').scrollWidth > d.querySelector('.app-settings-page').clientWidth + 1,
        tokens: { accent: token('--accent'), danger: token('--danger') },
        cards: [...d.querySelectorAll('.parallel-agent-config')].map(e => {
          const style = w.getComputedStyle(e), fields = e.querySelector('.parallel-member-fields'), foot = e.querySelector('.parallel-member-foot')
          return { rect: rect(e), inset: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth), fields: rect(fields), footer: rect(foot), remove: color(e.querySelector('.parallel-remove')), selected: color(e.querySelector('input:checked + .executor-option-surface')), heading: color(e.querySelector('.executor-picker-heading small')), values: [...e.querySelectorAll('.readable-select')].map(owner => { const input = owner.querySelector('select'), value = owner.querySelector('.readable-select-value'), s = w.getComputedStyle(owner); return { value: input.value, disabled: input.disabled, selectedLabel: input.selectedOptions[0]?.textContent, visibleLabel: value.textContent, rect: rect(owner), clipped: value.scrollWidth > value.clientWidth + 1 || value.scrollHeight > value.clientHeight + 1, outline: parseFloat(s.outlineWidth), offset: parseFloat(s.outlineOffset), color: color(value), background: s.backgroundColor } }) }
        }),
        nav: color(d.querySelector('.workflow-editor-nav [aria-pressed=true]')), add: color(d.querySelector('.parallel-members-heading button'))
      }
    })
    if (result.overflow) throw Error(`${name}: horizontal overflow`)
    for (const card of result.cards) {
      if (Math.abs(card.fields.width - (card.rect.width - card.inset)) > 1 || card.footer.top < card.fields.bottom - 1) throw Error(`${name}: configuration shares a column with metadata`)
      if (card.remove.text !== result.tokens.danger || card.heading.text !== result.tokens.accent || card.selected.text !== result.tokens.accent || card.selected.background === 'rgba(0, 0, 0, 0)') throw Error(`${name}: missing semantic color`)
      for (const value of card.values) if (value.visibleLabel !== value.selectedLabel || value.clipped || value.rect.left < card.rect.left || value.rect.right > card.rect.right || value.rect.height < 40) throw Error(`${name}: selected value is clipped: ${JSON.stringify(value)}`)
    }
    if (result.nav.text !== result.tokens.accent || result.add.text !== result.tokens.accent && result.add.background !== result.tokens.accent) throw Error(`${name}: constructive or selected action is not emphasized: ${JSON.stringify({ nav: result.nav, add: result.add, tokens: result.tokens })}`)
    states.push({ name, ...result }); return result
  }
  await inspect('two-members-long-model')
  await page.focus('select[aria-label="Agent 1 模型"]')
  const focused = await inspect('native-select-focus')
  if (focused.cards[0].values[0].outline < 2 || focused.cards[0].values[0].offset > -2) throw Error('Visible select surface has no contained keyboard focus')
  // macOS popup menus consume OS input outside the browser bridge; use native selection events.
  await page.selectOption('select[aria-label="Agent 1 模型"]', 'sonnet')
  await page.waitForFunction(() => document.querySelector('iframe').contentDocument.querySelector('select[aria-label="Agent 1 模型"]').value === 'sonnet')
  await inspect('native-model-change')
  await page.selectOption('select[aria-label="Agent 1 模型"]', 'opus')
  await page.selectOption('select[aria-label="Agent 1 推理强度"]', 'high')
  await page.waitForFunction(async () => { const saved = (await document.querySelector('iframe').contentWindow.foreman.getSettings()).execution.agents[0]; return saved.model === 'opus' && saved.effort === 'high' })
  const saved = await read(async d => (await d.defaultView.foreman.getSettings()).execution.agents[0])
  if (saved.model !== 'opus' || saved.effort !== 'high') throw Error('Model or effort did not save')
  await page.click('.parallel-agent-config:nth-child(2) .executor-option:has(input[aria-label="Antigravity"])')
  await page.waitForFunction(() => document.querySelector('iframe').contentDocument.querySelector('select[aria-label="Agent 2 推理强度"]').disabled)
  await inspect('native-effort-disabled')
  await read(d => d.querySelector('.parallel-agent-config').scrollIntoView({ block: 'center' }))
  const shot = await page.cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } })
  await fs.writeFile(`${output}/members-${suffix}.png`, Buffer.from(shot.data, 'base64'))
  await page.click('.parallel-members-heading button'); await page.waitForSelector('.parallel-agent-config:nth-child(3)')
  if (!(await read(d => d.querySelector('.parallel-members-heading button').disabled))) throw Error('Capacity action should be disabled at the limit')
  await page.click('button[aria-label="移除 Agent 3"]')
  if (await read(d => d.querySelectorAll('.parallel-agent-config').length !== 2 || d.querySelector('.parallel-members-heading button').disabled)) throw Error('Removing a member did not free capacity')
  await page.click('.workflow-editor-nav button:nth-child(1)')
  await page.waitForSelector('.role-card .readable-select-value')
  const role = await read(d => [...d.querySelectorAll('.role-card .readable-select')].map(e => ({ visible: e.querySelector('.readable-select-value').textContent, native: e.querySelector('select').selectedOptions[0]?.textContent })))
  if (role.some(value => value.visible !== value.native)) throw Error('Role selections differ from the native values')
  await page.fill('input[aria-label="组合名称"]', '视觉验收组合')
  await page.click('.workflow-preset-actions .accent-button')
  await page.waitForSelector('button[aria-label="删除此协作组合"]')
  await settle()
  const actions = await read(d => { const s = e => { const c = d.defaultView.getComputedStyle(e); return { color: c.color, background: c.backgroundColor } }; return { save: s(d.querySelector('.workflow-preset-actions .accent-button')), remove: s(d.querySelector('button[aria-label="删除此协作组合"]')) } })
  if (actions.save.color !== focused.tokens.accent && actions.save.background !== focused.tokens.accent || actions.remove.color !== focused.tokens.danger) throw Error('Saved workflow action colors are inconsistent')
  const report = { status: 'passed', fixture: true, width, height, theme, states, role, actions, saved, capacityAndRemoval: 'passed' }
  await fs.writeFile(`${output}/emphasis-${suffix}.json`, JSON.stringify(report, null, 2))
  return { status: report.status, width, theme, states: states.length, keyboardFocus: 'passed', persistence: 'passed', capacityAndRemoval: 'passed' }
}
