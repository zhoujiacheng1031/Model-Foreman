import type { KeyboardEvent } from 'react'

// Keep keyboard focus within a dialog or compact project picker until it closes.
export function cycleDialogFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Tab') return
  const dialog = event.currentTarget
  const controls = [...dialog.querySelectorAll<HTMLElement>('button,input,textarea,select,a[href],[tabindex]')]
    .filter(element => !element.matches(':disabled,[tabindex="-1"]') && element.getClientRects().length > 0)
  const first = controls[0], last = controls.at(-1)
  if (!first || !last) { event.preventDefault(); dialog.focus(); return }
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
}
