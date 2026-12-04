import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The disposable packaged profile exercises real styles and real empty-page rendering. */
export async function verifyWorkspacePages(window, output) {
  const web = window.webContents, states = []
  const waitFor = selector => web.executeJavaScript(`new Promise((resolve,reject)=>{const start=Date.now();const poll=()=>{if(document.querySelector(${JSON.stringify(selector)}))resolve(true);else if(Date.now()-start>5000)reject(Error('Missing page '+${JSON.stringify(selector)}));else setTimeout(poll,30)};poll()})`)
  for (const theme of ['light','dark']) {
    await web.executeJavaScript(`document.querySelector('button[aria-label="${theme==='light'?'白天':'黑夜'}主题"]').click()`)
    for (const [label, selector, name] of [['任务','.run-history-page','tasks'],['长期目标','.goal-page','goals'],['记忆治理','.memory-page','memory']]) {
      await web.executeJavaScript(`document.querySelector('button[aria-label="${label}"]').click()`)
      await waitFor(`${selector} .workspace-page-content`)
      await web.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
      const state = await web.executeJavaScript(`(() => {const page=document.querySelector(${JSON.stringify(selector)}),body=page.querySelector('.workspace-page-content'),heading=page.querySelector('.page-command-bar>div'),style=getComputedStyle(body);return {name:${JSON.stringify(name)},theme:document.documentElement.dataset.theme,headingFont:parseFloat(getComputedStyle(heading.querySelector('b')).fontSize),aligned:Math.abs(heading.getBoundingClientRect().left-body.getBoundingClientRect().left-parseFloat(style.paddingLeft))<=1,brandingRemoved:!document.querySelector('.project-workspace-sidebar .foreman-brand,.workspace-sidebar-brand'),overflow:page.scrollWidth>page.clientWidth+1||document.documentElement.scrollWidth>innerWidth+1}})()`)
      if(state.headingFont<22||!state.aligned||!state.brandingRemoved||state.overflow||state.theme!==theme)throw Error(`Packaged page regression: ${JSON.stringify(state)}`)
      states.push(state)
      writeFileSync(join(output,`packaged-${name}-${theme}.png`),(await web.capturePage()).toPNG())
    }
  }
  await web.executeJavaScript(`document.querySelector('button[aria-label="主对话"]').click()`)
  writeFileSync(join(output,'workspace-pages.json'),JSON.stringify({status:'passed',mode:'packaged-resources-in-electron',states},null,2))
}
