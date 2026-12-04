export async function verifyWorkspacePlacement(page,{output,viewport}){
  const fs=await import('node:fs/promises')
  if(await page.evaluate(()=>{const d=document.querySelector('iframe')?.contentDocument??document;return d.querySelector('button[aria-label="上下文摘要"]').getAttribute('aria-expanded')!=='true'}))await page.click('button[aria-label="上下文摘要"]')
  const placement=await page.evaluate(()=>{const d=document.querySelector('iframe')?.contentDocument??document,card=d.querySelector('.context-summary-card').getBoundingClientRect(),stage=d.querySelector('.conversation-stage').getBoundingClientRect();return {top:card.top-stage.top,right:stage.right-card.right,projectInSidebar:!!d.querySelector('.ide-sidebar .workspace-project-name'),branchInFooter:!!d.querySelector('.app-statusbar .statusbar-branch'),duplicates:!!d.querySelector('.topbar .workspace-pill,.topbar .header-branch'),overflow:d.documentElement.scrollWidth>d.documentElement.clientWidth}})
  if(placement.top<0||placement.top>24||placement.right<0||placement.right>24||!placement.projectInSidebar||!placement.branchInFooter||placement.duplicates||placement.overflow)throw Error(JSON.stringify(placement))
  const report={status:'passed',fixture:true,viewport,placement};await fs.writeFile(`${output}/placement-${viewport[0]<=900?'narrow':'wide'}.json`,JSON.stringify(report,null,2));return report
}
