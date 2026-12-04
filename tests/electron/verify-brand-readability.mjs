import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Inspect the installed payload through a disposable profile; never starts model work. */
export async function verifyBrandReadability(window, output) {
  const web = window.webContents, states = []
  const waitFor = selector => web.executeJavaScript(`new Promise((resolve,reject)=>{const start=Date.now();const poll=()=>{if(document.querySelector(${JSON.stringify(selector)}))resolve(true);else if(Date.now()-start>5000)reject(Error('Missing packaged UI: '+${JSON.stringify(selector)}));else setTimeout(poll,30)};poll()})`)
  await web.executeJavaScript(`document.querySelector('button[aria-label="主对话"]').click()`)
  await waitFor('.conversation-welcome .foreman-cat')
  const inspect = async name => {
    await web.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
    const state = await web.executeJavaScript(`(() => {
      const sidebar=document.querySelector('.project-workspace-sidebar'),footer=sidebar.querySelector('.workspace-sidebar-footer').getBoundingClientRect();
      const sizes=selector=>[...sidebar.querySelectorAll(selector)].map(e=>parseFloat(getComputedStyle(e).fontSize));
      return {name:${JSON.stringify(name)},brandingRemoved:!sidebar.querySelector('.workspace-sidebar-brand,.foreman-brand,.command-brand'),newChatTop:sidebar.querySelector('.workspace-new-chat').getBoundingClientRect().top,cats:document.querySelectorAll('.conversation-heading .foreman-cat,.conversation-welcome .foreman-cat').length,robots:document.querySelectorAll('svg.lucide-bot').length,navigation:sizes('.workspace-navigation button'),headings:sizes('.ide-section-heading b'),captions:sizes('.ide-side-empty,.ide-section-heading small'),footerVisible:footer.bottom<=innerHeight,overflow:document.documentElement.scrollWidth>innerWidth+1||sidebar.scrollWidth>sidebar.clientWidth+1};
    })()`)
    if(!state.brandingRemoved||state.newChatTop>90||state.cats!==2||state.robots||state.navigation.some(n=>n<14)||state.headings.some(n=>n<13)||state.captions.some(n=>n<12)||!state.footerVisible||state.overflow)throw Error(`Packaged brand/readability regression: ${JSON.stringify(state)}`)
    states.push(state)
    writeFileSync(join(output, `${name}.png`), (await web.capturePage()).toPNG())
  }
  await inspect('packaged-cat-welcome')
  await web.executeJavaScript(`document.querySelector('button[aria-label="任务"]').click()`)
  await waitFor('.ide-side-group')
  await inspect('packaged-readable-sidebar')
  await web.executeJavaScript(`document.querySelector('button[aria-label="主对话"]').click()`)
  await waitFor('.conversation-welcome .foreman-cat')
  writeFileSync(join(output,'brand-readability.json'),JSON.stringify({status:'passed',mode:'packaged-resources-in-electron',states},null,2))
}
