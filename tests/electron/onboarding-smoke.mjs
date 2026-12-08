// Run with Electron against built or packaged resources, using an isolated profile.
import { app } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyPackagedFocus } from './verify-ui-focus.mjs'
import { verifyMemberUi } from './verify-member-ui.mjs'
import { verifyConnectorServices } from './verify-connector-services.mjs'
import { verifyBrandReadability } from './verify-brand-readability.mjs'
import { verifyWorkspacePages } from './verify-workspace-pages.mjs'
import { verifyRepositoryGraph } from './verify-repository-graph.mjs'

const option = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const entry = option('entry'), root = option('smoke-root'), expected = option('expected') || 'pending'
if (!entry || !root || !resolve(root).includes('foreman-onboarding-smoke-')) throw Error('An explicit isolated smoke-test directory is required')
const profile = join(resolve(root), 'profile'), workspace = join(resolve(root), 'workspace'), output = join(resolve(root), 'results')
for (const directory of [profile, workspace, output]) mkdirSync(directory, { recursive: true })
app.setPath('userData', profile)
process.chdir(workspace)
let completed = false
const timeout = setTimeout(() => { writeFileSync(join(output, `failed-${expected}.txt`), 'Packaged setup smoke test timed out'); app.exit(1) }, 55_000)
app.on('browser-window-created', (_event, window) => {
  window.webContents.setBackgroundThrottling(false)
  window.webContents.once('did-finish-load', async () => {
    try {
      const state = await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
        const started=Date.now(); const poll=async()=>{
          if(window.foreman&&document.querySelector('.onboarding-shell,.workspace-new-chat')){
            const settings=await window.foreman.getSettings();
            resolve({status:settings.onboarding?.status,onboarding:!!document.querySelector('.onboarding-shell'),installBridge:typeof window.foreman.openConnectorInstallHelp,clients:document.querySelectorAll('.onboarding-client-list button[aria-label^="连接 "]').length});return;
          }
          if(Date.now()-started>40000){reject(Error('UI did not finish loading'));return}setTimeout(poll,50)
        };poll()
      })`)
      if (state.status !== expected || state.onboarding !== (expected === 'pending') || state.installBridge !== 'function' || (expected === 'pending' && state.clients !== 8)) throw Error(`Unexpected first-run state: ${JSON.stringify(state)}`)
      writeFileSync(join(output,'phase.txt'),'assets')
      const images = await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{const started=Date.now();const poll=()=>{const images=[...document.images];if(images.every(image=>image.complete)){const result=images.map(image=>({src:image.getAttribute('src'),loaded:image.naturalWidth>0}));if(result.some(image=>!image.loaded))reject(Error('Packaged images did not load: '+JSON.stringify(result)));else requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(result)))}else if(Date.now()-started>5000)reject(Error('Packaged images timed out'));else setTimeout(poll,30)};poll()})`)
      writeFileSync(join(output,'phase.txt'),'initial-read')
      if (expected === 'pending') {
        await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{const started=Date.now();const poll=()=>{const button=document.querySelector('.onboarding-skip');if(button&&!button.disabled)resolve(true);else if(Date.now()-started>40000)reject(Error('Skip configuration action did not become available'));else setTimeout(poll,50)};poll()})`)
        await window.webContents.executeJavaScript(`Promise.all([...document.querySelectorAll('.onboarding-shell button')].flatMap(button=>button.getAnimations()).map(animation=>animation.effect?.getComputedTiming().iterations===Infinity?Promise.resolve():animation.finished.catch(()=>{})))`)
        writeFileSync(join(output, `${expected}.png`), (await window.webContents.capturePage()).toPNG())
        await window.webContents.executeJavaScript(`document.querySelector('.onboarding-skip').click()`)
        await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{const started=Date.now();const poll=async()=>{if(document.querySelector('.workspace-new-chat')){const settings=await window.foreman.getSettings();if(settings.onboarding?.status!=='skipped')reject(Error('Skip was not saved'));else resolve(true)}else if(Date.now()-started>5000)reject(Error('Workspace did not open'));else setTimeout(poll,50)};poll()})`)
      }
      if (expected !== 'pending') writeFileSync(join(output, `${expected}.png`), (await window.webContents.capturePage()).toPNG())
      if (process.argv.includes('--brand-readability')) await verifyBrandReadability(window, output)
      if (process.argv.includes('--workspace-pages')) await verifyWorkspacePages(window, output)
      if (process.argv.includes('--repository-graph')) { writeFileSync(join(output,'phase.txt'),'repository-graph'); await verifyRepositoryGraph(window, output) }
      if (process.argv.includes('--ui-focus')) await verifyPackagedFocus(window, output)
      if (process.argv.includes('--member-ui')) await verifyMemberUi(window, output)
      if (process.argv.includes('--connector-services')) await verifyConnectorServices(window, output)
      writeFileSync(join(output, `${expected}.json`), JSON.stringify({ status: 'passed', expected, isolatedProfile: profile, packagedEntry: entry, engine: process.versions, initial: state, images, ...(expected === 'pending' ? { skipSaved: true } : {}) }, null, 2))
      completed = true; clearTimeout(timeout); app.quit()
    } catch (error) { writeFileSync(join(output, `failed-${expected}.txt`), String(error.stack || error)); clearTimeout(timeout); app.exit(1) }
  })
})
app.on('before-quit', () => { if (!completed) clearTimeout(timeout) })
await import(pathToFileURL(resolve(entry)).href)
