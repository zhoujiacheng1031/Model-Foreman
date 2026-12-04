import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Inspect the shipped bridge and local metadata; never run an updater or query releases. */
export async function verifyConnectorServices(window, output) {
  const web=window.webContents
  await web.executeJavaScript(`document.querySelector('button[aria-label="设置"]').click()`)
  await web.executeJavaScript(`new Promise((resolve,reject)=>{const start=Date.now();const poll=()=>{const group=document.querySelector('.settings-group-nav button:nth-child(1)');if(group){group.click();resolve(true)}else if(Date.now()-start>5000)reject(Error('Settings unavailable'));else setTimeout(poll,30)};poll()})`)
  await web.executeJavaScript(`new Promise((resolve,reject)=>{const start=Date.now();const poll=()=>{if(document.querySelector('.connector-maintenance[aria-busy=false]'))resolve(true);else if(Date.now()-start>15000)reject(Error('Connector maintenance did not load'));else setTimeout(poll,40)};poll()})`)
  const state=await web.executeJavaScript(`(async()=>{const api=['inspectConnectorMaintenance','updateConnector','openConnectorUpdateTerminal','openConnectorUpdateHelp','copyConnectorUpdateCommand','openConnectorDesktopHelp'].map(name=>({name,type:typeof window.foreman[name]})),local=await window.foreman.inspectConnectorMaintenance('codex',false),panel=document.querySelector('.connector-maintenance'),buttons=[...panel.querySelectorAll('button')].filter(e=>e.getClientRects().length).map(e=>({label:e.textContent.trim(),border:parseFloat(getComputedStyle(e).borderWidth),height:e.getBoundingClientRect().height}));return{api,local,buttons,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1}})()`)
  if(state.api.some(entry=>entry.type!=='function')||state.local.latestVersion||state.local.checkedAt||state.local.job||state.local.command&&!state.local.message.includes('排队')||state.overflow||state.buttons.some(button=>button.border<1||button.height<30))throw Error(`Packaged connector services failed: ${JSON.stringify(state)}`)
  await web.executeJavaScript(`document.querySelector('.connector-maintenance').scrollIntoView({block:'center'})`)
  await web.executeJavaScript(`Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})))`)
  writeFileSync(join(output,'packaged-connector-services.png'),(await web.capturePage()).toPNG())
  writeFileSync(join(output,'connector-services.json'),JSON.stringify({status:'passed',readOnly:true,mode:'packaged-resources-in-electron',...state},null,2))
}
