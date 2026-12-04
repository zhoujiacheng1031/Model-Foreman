/** Run with the ego-browser Page API against the local visual harness. No real model or remote writes. */
export async function verifyUnifiedShell(page,{output,viewport}){
  const {verifyIdeWorkspace}=await import('./ide-workspace.mjs')
  return verifyIdeWorkspace(page,{output,width:viewport?.[0]??1480,height:viewport?.[1]??940})
}

export async function verifySettingsAndProjectNavigation(page,{output}){
  const {verifyProjectSwitcher}=await import('./project-switcher.mjs')
  return verifyProjectSwitcher(page,{output})
}

export async function verifyReplyContinuity(page,{output}){
  const fs=await import('node:fs/promises')
  await page.goto('http://127.0.0.1:5188/tests/visual-harness.html?scenario=conversation-steering&case=shell-stream-final')
  await page.waitForSelector('textarea[aria-label="给主助手发送消息"]')
  await page.selectOption('select[aria-label="对话模式"]','discuss')
  await page.fill('textarea[aria-label="给主助手发送消息"]','解释项目结构，保持现有接口。')
  await page.click('button[aria-label="发送消息"]',{label:'发起一轮讨论回复'})
  await page.waitForSelector('.conversation-thinking')
  await page.evaluate(()=>{window.__streamSidebar=document.querySelector('.conversation-sidebar');window.__streamChat=document.querySelector('.conversation-main')})
  await page.click('button[aria-label="设置"]',{label:'回复过程中打开设置'})
  await page.waitForFunction(()=>!!document.querySelector('.conversation-tool[aria-label="设置"]')&&!document.querySelector('.conversation-thinking'))
  const background=await page.evaluate(()=>({sameSidebar:window.__streamSidebar===document.querySelector('.conversation-sidebar'),sameChat:window.__streamChat===document.querySelector('.conversation-main'),chatHidden:document.querySelector('.conversation-main').hidden,response:[...document.querySelectorAll('.conversation-assistant>p')].map(e=>e.textContent),oldSidebar:!!document.querySelector('.command-sidebar')}))
  await page.click('button[aria-label="主对话"]',{label:'返回读取已完成的回复'})
  const restored=await page.evaluate(()=>({mode:document.querySelector('select[aria-label="对话模式"]').value,text:document.querySelector('.conversation-messages').textContent,visible:!document.querySelector('.conversation-main').hidden,alerts:[...document.querySelectorAll('[role=alert]')].filter(e=>e.getClientRects().length).map(e=>e.textContent)}))
  if(!background.sameSidebar||!background.sameChat||!background.chatHidden||background.oldSidebar||!background.response.some(text=>text.includes('保留现有接口'))||restored.mode!=='discuss'||!restored.visible||restored.alerts.length)throw Error(`Reply continuity failed ${JSON.stringify({background,restored})}`)
  const report={status:'passed',fixture:true,background,restored};await fs.writeFile(`${output}/reply-continuity.json`,JSON.stringify(report,null,2));return report
}

export async function verifyWorkflowPresets(page,{output}){
  const fs=await import('node:fs/promises')
  await page.goto(`http://127.0.0.1:5188/tests/visual-harness.html?scenario=conversation-steering&case=workflow-presets-${Date.now()}`)
  await page.waitForSelector('.conversation-composer')
  const mainModel=await page.evaluate(()=>document.querySelector('select[aria-label="主助手模型"]').value)
  await page.click('button[aria-label="设置"]',{label:'检查协作组合设置'})
  await page.click('.settings-group-nav button >> nth=1',{label:'打开角色与流程设置'})
  await page.fill('input[aria-label="组合名称"]','开发组合')
  await page.click('.workflow-preset-actions button >> nth=0',{label:'保存开发协作组合'})
  await page.waitForFunction(async()=>((await window.foreman.getSettings()).workflowPresets??[]).length===1)
  const first=await page.evaluate(async()=>(await window.foreman.getSettings()).workflowPresets[0])
  await page.click('.role-card input[aria-label="Claude Code"]',{label:'为规划角色选择另一客户端'})
  await page.fill('input[aria-label="组合名称"]','方案组合')
  await page.click('.workflow-preset-actions button >> nth=1',{label:'另存不同的角色组合'})
  await page.waitForFunction(async()=>((await window.foreman.getSettings()).workflowPresets??[]).length===2)
  const second=await page.evaluate(async()=>(await window.foreman.getSettings()).workflowPresets.find(x=>x.name==='方案组合'))
  if(first.roles.planner.executor===second.roles.planner.executor)throw Error('Different client was not saved')
  await page.click('button[aria-label="主对话"]',{label:'在主对话切换协作组合'})
  await page.click('.conversation-workflow-menu summary',{label:'选择新任务协作分工'})
  await page.selectOption('.conversation-composer select[aria-label="协作组合"]',first.id)
  await page.waitForFunction(async()=>{const s=await window.foreman.getSettings();return s.roles.planner.executor==='codex'&&s.activeWorkflowPresetId===s.workflowPresets.find(x=>x.name==='开发组合')?.id})
  const switched=await page.evaluate(async()=>({settings:await window.foreman.getSettings(),mainModel:document.querySelector('select[aria-label="主助手模型"]').value}))
  if(switched.mainModel!==mainModel)throw Error('Changing workflow overwrote the independent main assistant model')
  await page.reload()
  await page.waitForSelector('.conversation-workflow-menu')
  await page.click('.conversation-workflow-menu summary',{label:'检查已保存的协作分工'})
  const restored=await page.evaluate(async()=>({settings:await window.foreman.getSettings(),selected:document.querySelector('.conversation-composer select[aria-label="协作组合"]').value}))
  if(restored.selected!==first.id||restored.settings.workflowPresets.length!==2)throw Error('Saved combinations did not survive reload')
  await page.click('button[aria-label="设置"]',{label:'检查保存组合的恢复状态'})
  await page.click('.settings-group-nav button >> nth=1',{label:'检查组合配置与账号说明'})
  await page.click('.workflow-presets summary',{label:'查看真实账号与订阅行为'})
  const accountCopy=await page.evaluate(()=>document.querySelector('.workflow-presets details').textContent)
  if(!accountCopy.includes('不保存或切换 CLI 登录账号'))throw Error('Account limitation is not visible')
  await page.screenshot({path:`${output}/workflow-presets-wide.png`})
  const report={status:'passed',fixture:true,first,second,mainModel,restored:restored.selected,accountCopy}
  await fs.writeFile(`${output}/workflow-presets.json`,JSON.stringify(report,null,2))
  return {status:report.status,first:first.name,second:second.name,restored:report.restored}
}

export async function verifySaveBeforeSend(page,{output}){
  const fs=await import('node:fs/promises')
  await page.goto(`http://127.0.0.1:5188/tests/visual-harness.html?scenario=conversation-steering&case=config-save-order-${Date.now()}`)
  await page.waitForSelector('.conversation-composer')
  await page.evaluate(()=>{
    if(location.hostname!=='127.0.0.1'||!location.pathname.endsWith('/tests/visual-harness.html'))throw Error('Fixture only')
    const bridge=window.foreman,save=bridge.saveSettings,send=bridge.sendConversationMessage
    window.__saveOrder=[]
    bridge.saveSettings=next=>new Promise(resolve=>{window.__saveOrder.push('save-start');window.__releaseSettings=async()=>{const value=await save(next);window.__saveOrder.push('save-done');resolve(value)}})
    bridge.sendConversationMessage=async input=>{window.__saveOrder.push('send');return send(input)}
  })
  await page.click('button[aria-label="设置"]',{label:'编辑接下来委派的配置'})
  await page.click('.settings-group-nav button >> nth=1',{label:'修改规划角色模型'})
  await page.selectOption('.role-card label select >> nth=0','gpt-5.6-terra')
  await page.click('button[aria-label="主对话"]',{label:'配置保存中返回主对话'})
  await page.selectOption('select[aria-label="对话模式"]','discuss')
  await page.fill('textarea[aria-label="给主助手发送消息"]','检查配置保存顺序，不委派任务。')
  await page.click('button[aria-label="发送消息"]',{label:'检查发送等待配置保存'})
  await page.waitForFunction(()=>!!window.__releaseSettings)
  const waiting=await page.evaluate(()=>({events:window.__saveOrder,disabled:document.querySelector('button[aria-label="发送消息"]').disabled}))
  if(waiting.events.includes('send')||!waiting.disabled)throw Error('Message used unpersisted configuration')
  await page.evaluate(async()=>window.__releaseSettings())
  await page.waitForFunction(()=>window.__saveOrder.includes('send')&&!document.querySelector('.conversation-thinking'))
  const order=await page.evaluate(()=>window.__saveOrder)
  if(order.indexOf('save-done')>order.indexOf('send'))throw Error('Wrong configuration save order')
  const report={status:'passed',fixture:true,waiting,order}
  await fs.writeFile(`${output}/save-before-send.json`,JSON.stringify(report,null,2))
  return report
}
