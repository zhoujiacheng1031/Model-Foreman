import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Native-shell counterpart to the browser's member-card fixture regression. */
export async function verifyMemberUi(window, output) {
  const web = window.webContents
  const waitFor = expression => web.executeJavaScript(`new Promise((resolve,reject)=>{const start=Date.now();const poll=()=>{if(${expression})resolve(true);else if(Date.now()-start>8000)reject(Error('Member UI timed out'));else setTimeout(poll,30)};poll()})`)
  const paint = () => web.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
  await web.executeJavaScript(`document.querySelector('button[aria-label="设置"]').click()`)
  await waitFor("document.querySelector('.settings-group-nav')")
  await web.executeJavaScript(`document.querySelector('.settings-group-nav button:nth-child(2)').click()`)
  await waitFor("document.querySelector('.workflow-editor-nav')")
  await web.executeJavaScript(`document.querySelector('.workflow-editor-nav button:nth-child(3)').click()`)
  await waitFor("document.querySelector('select[aria-label=" + JSON.stringify('最大并行 Agent 数') + "]')")
  await web.executeJavaScript(`{const e=document.querySelector('select[aria-label="最大并行 Agent 数"]');e.value='2';e.dispatchEvent(new Event('change',{bubbles:true}))}`)
  await web.executeJavaScript(`document.querySelector('.parallel-members-heading button').click()`)
  await waitFor("document.querySelector('select[aria-label=" + JSON.stringify('Agent 1 模型') + "]')")
  await web.executeJavaScript(`document.querySelector('.parallel-agent-config input[aria-label="Codex CLI"]').click()`)
  const initial = await web.executeJavaScript(`(() => {const e=document.querySelector('select[aria-label="Agent 1 模型"]');e.value=e.options[0].value;e.dispatchEvent(new Event('change',{bubbles:true}));return{first:e.value,options:[...e.options].map(o=>o.value)}})()`)
  if (initial.options.length < 2) throw Error('Native model selection needs at least two options')
  window.focus(); web.focus()
  await web.executeJavaScript(`document.querySelector('select[aria-label="Agent 1 模型"]').focus()`)
  // Native popup menus consume OS input outside webContents. Check actual Tab focus here;
  // selection change events are covered here and by the browser's selectOption interaction.
  for (const modifiers of [[], ['shift']]) {
    web.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers }); web.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers }); await paint()
  }
  const keyboardFocus = await web.executeJavaScript(`(() => {const e=document.querySelector('select[aria-label="Agent 1 模型"]'),s=getComputedStyle(e.closest('.readable-select'));return document.activeElement===e&&e.matches(':focus-visible')&&parseFloat(s.outlineWidth)>=2&&parseFloat(s.outlineOffset)<=-2})()`)
  if (!keyboardFocus) throw Error('Native select keyboard focus is not visible')
  await web.executeJavaScript(`{const e=document.querySelector('select[aria-label="Agent 1 模型"]');e.value=e.options[1].value;e.dispatchEvent(new Event('change',{bubbles:true}))}`)
  await paint()
  const result = await web.executeJavaScript(`(() => {
    const card=document.querySelector('.parallel-agent-config'),input=card.querySelector('select[aria-label="Agent 1 模型"]'),owner=input.closest('.readable-select'),value=owner.querySelector('.readable-select-value'),fields=card.querySelector('.parallel-member-fields').getBoundingClientRect(),foot=card.querySelector('.parallel-member-foot').getBoundingClientRect();
    return{value:input.value,label:input.selectedOptions[0]?.textContent,visible:value.textContent,clipped:value.scrollWidth>value.clientWidth+1||value.scrollHeight>value.clientHeight+1,fields:{width:fields.width,bottom:fields.bottom},footer:{width:foot.width,top:foot.top},cardWidth:card.clientWidth};
  })()`)
  if (result.value === initial.first || result.visible !== result.label || result.clipped || result.fields.width < result.cardWidth * .8 || result.footer.top < result.fields.bottom) throw Error(`Native member regression: ${JSON.stringify({ initial, result })}`)
  await web.executeJavaScript(`new Promise((resolve,reject)=>{const start=Date.now();const poll=async()=>{const settings=await window.foreman.getSettings();if(settings.execution?.agents[0]?.model===${JSON.stringify(result.value)})resolve(true);else if(Date.now()-start>8000)reject(Error('Native model choice did not save'));else setTimeout(poll,30)};poll()})`)
  await web.executeJavaScript(`document.querySelector('.parallel-agent-config').scrollIntoView({block:'center'})`)
  await paint()
  writeFileSync(join(output, 'packaged-member-ui.png'), (await web.capturePage()).toPNG())
  writeFileSync(join(output, 'member-ui.json'), JSON.stringify({ status: 'passed', keyboardFocus: 'passed', persistence: 'passed', selection: 'native-select-change-event', initial, result }, null, 2))
}
