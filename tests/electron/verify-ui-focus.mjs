import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Check the shipped stylesheet cascade, without touching the user's real profile. */
export async function verifyPackagedFocus(window, output) {
  const web = window.webContents, states = []
  const paint = () => web.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
  const inspect = async (name, selector, ownerSelector) => {
    const state = await web.executeJavaScript(`(() => {
      const input=document.querySelector(${JSON.stringify(selector)}),owner=document.querySelector(${JSON.stringify(ownerSelector)});
      if(!input||!owner)throw Error('Missing packaged focus control: '+${JSON.stringify(name)});
      input.focus();
      const field=getComputedStyle(input),surface=getComputedStyle(owner),r=owner.getBoundingClientRect();
      return {name:${JSON.stringify(name)},active:document.activeElement===input,innerOutline:parseFloat(field.outlineWidth),innerRadius:field.borderRadius,innerShadow:field.boxShadow,outline:parseFloat(surface.outlineWidth),offset:parseFloat(surface.outlineOffset),viewport:{width:innerWidth,height:innerHeight},rect:{left:r.left,top:r.top,right:r.right,bottom:r.bottom},overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1};
    })()`)
    if (!state.active || state.innerOutline || state.innerRadius !== '0px' || state.innerShadow !== 'none' || state.outline < 2 || state.outline + state.offset > 0 || state.overflow || state.rect.left < 0 || state.rect.right > state.viewport.width) throw Error(`Packaged focus regression: ${JSON.stringify(state)}`)
    states.push(state); await paint()
    writeFileSync(join(output, `${name}.png`), (await web.capturePage()).toPNG())
  }
  await inspect('packaged-sidebar-focus', 'input[aria-label="搜索项目或对话"]', '.conversation-search')
  window.focus(); web.focus(); await paint()
  const attached=web.debugger.isAttached()
  if(!attached)web.debugger.attach('1.3')
  try {
    await web.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
    await web.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
  } finally { if(!attached)web.debugger.detach() }
  await paint()
  const keyboard = await web.executeJavaScript(`(() => {const e=document.activeElement,s=getComputedStyle(e);return {tag:e.tagName,label:e.getAttribute('aria-label'),visible:e.matches(':focus-visible'),outline:parseFloat(s.outlineWidth),offset:parseFloat(s.outlineOffset)}})()`)
  if (!keyboard.visible || keyboard.outline < 2 || keyboard.outline + keyboard.offset > 0) throw Error(`Packaged keyboard focus missing: ${JSON.stringify(keyboard)}`)
  states.push({ name: 'packaged-keyboard', ...keyboard })
  await web.executeJavaScript(`document.querySelector('button[aria-label="设置"]').click()`)
  await web.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const poll=()=>{if(document.querySelector('.ide-settings-search input'))resolve(true);else if(++n>100)reject(Error('Packaged settings did not open'));else setTimeout(poll,30)};poll()})`)
  await inspect('packaged-settings-focus', '.ide-settings-search input', '.ide-settings-search')
  writeFileSync(join(output, 'ui-focus.json'), JSON.stringify({ status: 'passed', mode: 'packaged-resources-in-electron', keyboardDriver:'CDP', states }, null, 2))
}
