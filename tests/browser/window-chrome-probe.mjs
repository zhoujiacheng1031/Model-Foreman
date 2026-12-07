/** Read-only browser probe. Run after each page transition, resize and keyboard focus. */
export default function inspectWindowChrome() {
  const visible = node => node.getClientRects().length && !node.closest('[hidden]')
  const toolbar = [...document.querySelectorAll('.topbar,.cp-titlebar,.onboarding-titlebar')].find(visible)
  if (!toolbar) throw new Error('No visible window toolbar')
  const rect = toolbar.getBoundingClientRect()
  const failures = []
  const controls = [...toolbar.querySelectorAll('button,a,input,select,summary')].filter(visible).map(node => {
    const box = node.getBoundingClientRect()
    const label = node.getAttribute('aria-label') || node.textContent.trim()
    if (box.top < rect.top + 4 || box.bottom > rect.bottom - 4) failures.push(`${label}: insufficient vertical clearance`)
    if (box.left < rect.left + 16 || box.right > rect.right - 24) failures.push(`${label}: insufficient horizontal clearance`)
    if (document.documentElement.dataset.windowPlatform === 'darwin' && box.left < 104) failures.push(`${label}: overlaps native controls`)
    return { label, x:box.x, y:box.y, width:box.width, height:box.height }
  })
  if (Math.abs(rect.x) > 1 || Math.abs(rect.y) > 1 || Math.abs(rect.width - innerWidth) > 1) failures.push('Toolbar does not span the window top')
  if (rect.height < 36 || rect.height > 40) failures.push('Toolbar must stay compact (36–40px)')
  const rail = document.querySelector('.workspace-rail')
  if (visible(rail || toolbar) && rail && rail.getBoundingClientRect().top < rect.bottom - 1) failures.push('Navigation rail crosses native controls')
  if (document.documentElement.scrollWidth > innerWidth + 1 || document.documentElement.scrollHeight > innerHeight + 1) failures.push('Window content overflows')
  return { viewport:{width:innerWidth,height:innerHeight}, platform:document.documentElement.dataset.windowPlatform,
    toolbar:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}, controls, failures }
}
