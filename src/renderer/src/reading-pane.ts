import { useLayoutEffect, useRef, useState } from 'react'

/** Wide layouts show both panes; compact layouts drill into the selected item. */
export function useReadingPane(selectionKey?: string) {
  const [detailOpen, setDetailOpen] = useState(false)
  const listRef = useRef<HTMLElement>(null)
  const detailRef = useRef<HTMLElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const returning = useRef(false)
  useLayoutEffect(() => {
    if (detailOpen && backRef.current?.getClientRects().length) {
      detailRef.current?.focus({ preventScroll: true })
    } else if (returning.current) {
      returning.current = false
      const selected = listRef.current?.querySelector<HTMLElement>('[aria-current=true]')
      selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      selected?.focus({ preventScroll: true })
    }
  }, [detailOpen, selectionKey])
  return {
    detailOpen, listRef, detailRef, backRef,
    openDetail: () => setDetailOpen(true),
    showList: () => setDetailOpen(false),
    backToList: () => { returning.current = true; setDetailOpen(false) },
  }
}
