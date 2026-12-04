/** UI-only fixture: never launches a real package manager, update terminal or login. */
export async function verifyConnectorServices(page,{output,width=1480,height=940,theme='light'}) {
  const fs=await import('node:fs/promises'),suffix=`${width}-${theme}`,states=[]
  const read=fn=>page.evaluate(`(${fn.toString()})(document.querySelector('iframe').contentDocument)`)
  const prepare=async query=>{
    const url=`http://127.0.0.1:5188/tests/visual-harness.html?scenario=conversation-steering&case=services-${suffix}-${Date.now()}${query}`
    await page.goto(url);await page.evaluate(({url,width,height})=>{const f=document.createElement('iframe');f.width=String(width);f.height=String(height);f.style='border:0;position:absolute;left:0;top:0';f.src=url+'&frame=1';document.body.replaceChildren(f)},{url,width,height})
  }
  const capture=async name=>{
    await read(d=>Promise.all(d.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))))
    const state=await read(d=>{const surface=d.querySelector('.onboarding-shell,.app-settings-page'),skip=d.querySelector('.onboarding-skip'),w=d.defaultView;const r=skip?.getBoundingClientRect(),s=skip&&w.getComputedStyle(skip);return{overflow:d.documentElement.scrollWidth>d.documentElement.clientWidth+1||surface.scrollWidth>surface.clientWidth+1,skip:skip?{border:parseFloat(s.borderWidth),height:r.height,left:r.left,right:r.right,top:r.top,bottom:r.bottom,disabled:skip.disabled}:undefined,phase:d.querySelector('.connector-update-state')?.className,feedback:d.querySelector('.connector-update-state')?.textContent,errors:d.defaultView.workflowQA?.errors??[]}})
    if(state.overflow||state.errors.length)throw Error(`${name}: ${JSON.stringify(state)}`)
    const aligned=await read(d=>{const facts=d.querySelector('.connector-facts'),heading=d.querySelector('.connector-detail .connector-maintenance h3');return !facts||!heading||Math.abs(facts.getBoundingClientRect().left+parseFloat(d.defaultView.getComputedStyle(facts).paddingLeft)-heading.getBoundingClientRect().left)<=1})
    if(!aligned)throw Error(`${name}: maintenance is not aligned with the connector body`)
    if(state.skip&&(state.skip.border<1||state.skip.height<36||state.skip.right>width||state.skip.bottom>height))throw Error('Skip action is faint or outside the viewport')
    states.push({name,...state,aligned});const shot=await page.cdp('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width,height,scale:1}});await fs.writeFile(`${output}/${name}-${suffix}.png`,Buffer.from(shot.data,'base64'))
  }
  await prepare('&onboarding=empty&maintenance=hang');await page.waitForSelector('.onboarding-shell')
  await page.click(`button[aria-label="${theme==='light'?'白天':'黑夜'}主题"]`)
  if(!(await read(d=>d.querySelector('.onboarding-connection').getAttribute('aria-busy')==='true'&&!d.querySelector('.onboarding-skip').disabled)))throw Error('Passive detection blocks skipping setup')
  await capture('01-skip-during-detection');await page.click('.onboarding-skip');await page.waitForSelector('.workspace-new-chat')
  if((await read(async d=>(await d.defaultView.foreman.getSettings()).onboarding.status))!=='skipped')throw Error('Skipping setup was not saved')

  await prepare('&maintenance=all');await page.waitForSelector('.workspace-new-chat');await page.click(`button[aria-label="${theme==='light'?'白天':'黑夜'}主题"]`)
  await page.click('button[aria-label="设置"]');await page.waitForSelector('.connector-maintenance .maintenance-actions .accent-button:enabled')
  if((await read(d=>d.defaultView.maintenanceQA.calls.filter(c=>c.type==='check').length))!==0)throw Error('A remote release check ran without a user action')
  await page.click('.connector-maintenance > header button');await page.waitForSelector('.connector-update-state.update_available')
  await page.click('.maintenance-details summary');await page.click('loc=role:button[name="复制更新命令"]')
  if(!(await read(d=>d.defaultView.maintenanceQA.calls.some(c=>c.type==='copy-update'&&c.kind==='codex'))))throw Error('Copy update command did not use the bridge')
  await page.focus('.connector-maintenance > header button');await page.press('.connector-maintenance > header button','Tab')
  const keyboard=await read(d=>{const e=d.activeElement,s=d.defaultView.getComputedStyle(e);return{visible:e.matches(':focus-visible'),width:parseFloat(s.outlineWidth),offset:parseFloat(s.outlineOffset)}})
  if(!keyboard.visible||keyboard.width<2||keyboard.width+keyboard.offset>0)throw Error('Maintenance keyboard focus is not contained')
  await capture('02-update-available')
  await page.click('.connector-maintenance > .maintenance-actions .accent-button');await page.waitForSelector('.connector-update-state.queued');await capture('03-update-queued')
  await read(d=>{d.defaultView.maintenanceQA.phase='running'});await page.waitForSelector('.connector-update-state.running');await page.click('.maintenance-log summary');await capture('04-update-running')
  await read(d=>{d.defaultView.maintenanceQA.phase='failed'});await page.waitForSelector('.connector-update-state.failed');await capture('05-update-failed')
  if(!(await read(d=>d.querySelector('.maintenance-log').open&&d.querySelector('.connector-maintenance > .maintenance-actions .accent-button').textContent.includes('重试'))))throw Error('Failure has no log or retry')
  await page.click('.connector-maintenance > .maintenance-actions .accent-button');await read(d=>{d.defaultView.maintenanceQA.phase='completed'});await page.waitForSelector('.connector-update-state.completed')
  if(!(await read(d=>d.querySelector('.connector-maintenance dd').textContent==='2.0.0')))throw Error('Completion did not display the rechecked version')
  await capture('06-update-completed')
  await page.click('.executor-option:has(input[aria-label="Claude Code"])')
  await page.waitForSelector('.connector-maintenance > header button:enabled')
  if(await read(d=>!!d.querySelector('.maintenance-log')))throw Error('A previous connector job leaked into another connector')
  await read(d=>{d.defaultView.maintenanceQA.mode='offline'});await page.click('.connector-maintenance > header button');await page.waitForSelector('.connector-update-state.check_failed');await capture('07-check-offline')
  await page.click('.connector-desktop-actions button:nth-child(2)')
  if(!(await read(d=>d.defaultView.maintenanceQA.calls.some(c=>c.type==='desktop-help'&&c.kind==='claude'))))throw Error('Desktop update help was confused with the CLI')
  await read(d=>{d.defaultView.maintenanceQA.mode='busy'})
  // A fresh local inspect reflects live-task blocking without calling the updater.
  await page.click('.connector-maintenance > .maintenance-actions button:nth-child(2)')
  await page.waitForFunction(()=>document.querySelector('iframe').contentDocument.querySelector('.connector-maintenance > .maintenance-actions .accent-button')?.disabled)
  await capture('08-update-blocked')
  await read(d=>{d.defaultView.maintenanceQA.mode=''});await page.click('.executor-option:has(input[aria-label="Antigravity"])');await page.waitForFunction(()=>document.querySelector('iframe').contentDocument.querySelector('.connector-maintenance .connector-update-state')?.textContent.includes('安装渠道'))
  if(await read(d=>!!d.querySelector('.connector-maintenance > header button')))throw Error('Native-only updater claims a remote release check')
  await capture('09-native-updater')
  await page.click('.executor-option:has(input[aria-label="ZCode"])');await page.waitForSelector('.connector-maintenance > .maintenance-actions .accent-button')
  if(!(await read(d=>d.querySelector('.connector-maintenance > .maintenance-actions .accent-button').textContent.includes('官方更新入口'))))throw Error('Desktop-managed client has an invented update command')
  await capture('10-desktop-managed')
  const calls=await read(d=>d.defaultView.maintenanceQA.calls)
  const report={status:'passed',fixture:true,width,height,theme,states,keyboard,skipWhileDetecting:'passed',calls}
  await fs.writeFile(`${output}/connector-services-${suffix}.json`,JSON.stringify(report,null,2))
  return {status:report.status,width,theme,states:states.length,skipWhileDetecting:'passed'}
}
