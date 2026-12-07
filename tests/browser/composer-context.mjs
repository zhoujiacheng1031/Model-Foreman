/** Read-only geometry guard: project controls and message input share one surface. */
export function inspectComposerSurface() {
  const d=document.querySelector('iframe')?.contentDocument??document
  const form=d.querySelector('.conversation-composer'),context=d.querySelector('.conversation-composer-context')
  if(!form||!context)throw Error('Missing conversation composer')
  const rect=form.getBoundingClientRect(),header=context.getBoundingClientRect(),style=d.defaultView.getComputedStyle(context),failures=[]
  if(!form.contains(context))failures.push('Project and workflow controls are detached from the composer')
  if([style.borderTopWidth,style.borderLeftWidth,style.borderRightWidth].some(value=>parseFloat(value)>0)||parseFloat(style.borderTopLeftRadius)>0)failures.push('Context row has a separate frame')
  if(header.left<rect.left||header.right>rect.right||header.top<rect.top||header.bottom>rect.bottom)failures.push('Context row extends outside the composer')
  if(form.scrollWidth>form.clientWidth+1||d.documentElement.scrollWidth>d.documentElement.clientWidth+1)failures.push('Composer overflows the viewport')
  return {form:rect.toJSON(),context:header.toJSON(),failures}
}

/** UI regression guard for the compact composer and independent project/branch controls. */
export async function verifyComposerContext(page,{output,viewport}) {
  const fs=await import('node:fs/promises')
  const measure=()=>page.evaluate(()=>{
    const d=document.querySelector('iframe')?.contentDocument??document,f=d.querySelector('.conversation-composer'),t=f.querySelector('textarea'),controls=[...f.querySelectorAll('footer>div>select,footer>div>details,footer>button')]
    return {form:f.getBoundingClientRect().toJSON(),input:t.getBoundingClientRect().toJSON(),outline:d.defaultView.getComputedStyle(t).outlineWidth,background:d.defaultView.getComputedStyle(t).backgroundColor,controls:controls.map(e=>({x:e.getBoundingClientRect().x,y:e.getBoundingClientRect().y,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height})),overflow:f.scrollWidth>f.clientWidth+1||d.documentElement.scrollWidth>d.documentElement.clientWidth,project:d.querySelector('.workspace-project-name[aria-current="true"]').textContent,branch:d.querySelector('.workspace-project.current .workspace-tree-source').textContent}
  })
  const capture=async name=>{if(viewport){const shot=await page.cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,clip:{x:0,y:0,width:viewport[0],height:viewport[1],scale:1}});await fs.writeFile(`${output}/${name}.png`,Buffer.from(shot.data,'base64'))}else await page.screenshot({path:`${output}/${name}.png`})}
  await page.fill('textarea[aria-label="给主助手发送消息"]','修复登录问题，保留现有接口。')
  const single=await measure()
  if(single.form.width>761||single.form.height>170||single.input.height>44||single.outline!=='0px'||single.background!=='rgba(0, 0, 0, 0)'||single.overflow||Math.max(...single.controls.map(x=>x.y))-Math.min(...single.controls.map(x=>x.y))>5)throw Error(`Composer is not compact ${JSON.stringify(single)}`)
  await capture(`composer-${viewport?'narrow':'wide'}`)
  if(!viewport){const shot=await page.cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,clip:{x:single.form.x-16,y:single.form.y-12,width:single.form.width+32,height:single.form.height+60,scale:1}});await fs.writeFile(`${output}/composer-detail.png`,Buffer.from(shot.data,'base64'))}
  await page.press('textarea[aria-label="给主助手发送消息"]','Shift+Enter')
  const shift=await page.evaluate(()=>{const d=document.querySelector('iframe')?.contentDocument??document;return{draft:d.querySelector('textarea[aria-label="给主助手发送消息"]').value,turns:d.querySelectorAll('.conversation-turn').length}})
  if(!shift.draft.includes('\n')||shift.turns)throw Error('Shift+Enter submitted a message')
  await page.fill('textarea[aria-label="给主助手发送消息"]',Array.from({length:14},(_,i)=>`第 ${i+1} 行：保留输入内容`).join('\n'))
  const multiline=await measure()
  if(multiline.input.height<=single.input.height||multiline.input.height>145||multiline.overflow)throw Error('Multiline sizing regression')
  await page.fill('textarea[aria-label="给主助手发送消息"]','保留这条草稿')
  const restored=await measure()
  if(restored.input.height!==single.input.height)throw Error('Input did not shrink after deleting content')
  await page.click('.conversation-workflow-menu summary',{label:'检查工具栏中的协作分工'})
  await page.waitForSelector('.conversation-workflow-menu[open] .conversation-workflow-choice')
  const menu=await page.evaluate(()=>{const d=document.querySelector('iframe')?.contentDocument??document,r=d.querySelector('.conversation-workflow-choice').getBoundingClientRect();return{x:r.x,right:r.right,width:d.documentElement.clientWidth}})
  if(menu.x<0||menu.right>menu.width)throw Error('Workflow menu overflows')
  await page.press('.conversation-workflow-menu summary','Escape')
  await page.click('button[aria-label="添加或打开项目"]',{label:'检查独立的项目入口'})
  await page.waitForSelector('.project-picker[open]')
  const project=await page.evaluate(()=>{const d=document.querySelector('iframe')?.contentDocument??document;return{open:!!d.querySelector('.project-picker[open]'),branchOpen:!!d.querySelector('.branch-picker[open]')}})
  if(!project.open||project.branchOpen)throw Error('Project and branch controls share a dialog')
  await page.click('button[aria-label="关闭项目选择"]',{label:'返回原对话草稿'})
  await page.click('.workspace-project.current .workspace-tree-source',{label:'检查独立的分支入口'})
  await page.waitForSelector('.branch-picker[open]')
  const branch=await page.evaluate(()=>{const d=document.querySelector('iframe')?.contentDocument??document;return{open:!!d.querySelector('.branch-picker[open]'),projectOpen:!!d.querySelector('.project-picker[open]'),branches:d.querySelectorAll('.branch-picker nav button').length,draft:d.querySelector('textarea[aria-label="给主助手发送消息"]').value}})
  if(!branch.open||branch.projectOpen||!branch.branches||branch.draft!=='保留这条草稿')throw Error('Independent branch panel or draft continuity failed')
  await capture(`branch-${viewport?'narrow':'wide'}`)
  await page.click('button[aria-label="关闭分支选择"]',{label:'返回紧凑输入区'})
  const report={status:'passed',fixture:true,viewport:viewport??'native',single,multiline,restored,menu,shift,project,branch}
  await fs.writeFile(`${output}/composer-${viewport?'narrow':'wide'}.json`,JSON.stringify(report,null,2))
  return {status:'passed',height:single.form.height,width:single.form.width,multilineHeight:multiline.input.height}
}

export async function verifyBranchActions(page,{output}) {
  const fs=await import('node:fs/promises'),results=[]
  for(const scenario of ['clean','error','dirty']){
    await page.goto(`http://127.0.0.1:5188/tests/visual-harness.html?scenario=conversation-steering&case=branch-${scenario}-${Date.now()}&branch-fixture=${scenario}`)
    await page.waitForSelector('.conversation-composer')
    await page.fill('textarea[aria-label="给主助手发送消息"]','分支切换时保留草稿')
    await page.click('.workspace-project.current .workspace-tree-source',{label:'查看独立本地分支列表'})
    await page.waitForSelector('button[aria-label="切换到分支 feature/interface"]')
    if(scenario==='dirty'){
      const state=await page.evaluate(()=>({disabled:document.querySelector('button[aria-label="切换到分支 feature/interface"]').disabled,message:document.querySelector('.branch-note').textContent,switches:window.branchQA.switches.length}))
      if(!state.disabled||!state.message.includes('未提交改动')||state.switches)throw Error('Dirty branch switch was not blocked')
      results.push({scenario,...state});continue
    }
    await page.click('button[aria-label="切换到分支 feature/interface"]',{label:'切换到选定的本地分支'})
    if(scenario==='clean'){
      await page.waitForFunction(()=>!document.querySelector('.branch-picker')&&document.querySelector('.workspace-project.current .workspace-tree-source').textContent.includes('feature/interface'))
      const state=await page.evaluate(()=>({draft:document.querySelector('textarea[aria-label="给主助手发送消息"]').value,switches:window.branchQA.switches,branch:document.querySelector('.workspace-project.current .workspace-tree-source').textContent,project:document.querySelector('.workspace-project-name[aria-current="true"]').textContent}))
      if(state.draft!=='分支切换时保留草稿'||state.switches.length!==1||state.switches[0].expectedBranch!=='main')throw Error('Branch switch lost context')
      results.push({scenario,...state})
    }else{
      await page.waitForSelector('.branch-picker [role="alert"]')
      const state=await page.evaluate(()=>({error:document.querySelector('.branch-picker [role="alert"]').textContent,branch:document.querySelector('.workspace-project.current .workspace-tree-source').textContent,globalErrors:document.querySelectorAll('.error-toast').length}))
      if(!state.error.includes('其他工作区占用')||!state.branch.includes('main')||state.globalErrors)throw Error('Branch failure was not owned by the branch dialog')
      results.push({scenario,...state})
    }
  }
  const report={status:'passed',fixture:true,results};await fs.writeFile(`${output}/branch-actions.json`,JSON.stringify(report,null,2));return report
}
