import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, MoreHorizontal } from 'lucide-react'

/** Secondary actions behave alike wherever they appear: outside/Escape dismisses. */
export function ActionMenu({ label, children, className = '', contentClassName = '', title = '更多', compact = false }: {
  label: string; children: ReactNode; className?: string; contentClassName?: string; title?: string; compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [position,setPosition] = useState({left:0,top:0})
  const id = useId()
  useLayoutEffect(()=>{
    if(!open||!trigger.current||!popup.current)return
    const rect=trigger.current.getBoundingClientRect(),box=popup.current.getBoundingClientRect()
    setPosition({left:Math.max(8,Math.min(rect.right-box.width,innerWidth-box.width-8)),top:Math.max(8,Math.min(rect.bottom+box.height+6<=innerHeight?rect.bottom+6:rect.top-box.height-6,innerHeight-box.height-8))})
    popup.current.querySelector<HTMLButtonElement>('button:enabled')?.focus()
  },[open])
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)&&!popup.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    const scroll = (event: Event) => { if(!popup.current?.contains(event.target as Node))setOpen(false) }
    const resize = () => { setOpen(false) }
    document.addEventListener('scroll',scroll,true)
    window.addEventListener('resize',resize)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      document.removeEventListener('scroll',scroll,true)
      window.removeEventListener('resize',resize)
    }
  }, [open])
  const keyDown=(event:ReactKeyboardEvent<HTMLElement>)=>{
    if(open&&event.key==='Escape'){event.preventDefault();event.stopPropagation();setOpen(false);trigger.current?.focus()}
  }
  const blur = (event: FocusEvent<HTMLElement>) => {
    if (!root.current?.contains(event.relatedTarget as Node|null)&&!popup.current?.contains(event.relatedTarget as Node|null)) setOpen(false)
  }
  const content = open && <div ref={popup} id={id} className={`action-menu-content floating-action-menu ${contentClassName}`} style={position} role="group" aria-label={label} onBlur={blur} onKeyDown={keyDown} onClick={event => {
      const button = (event.target as HTMLElement).closest('button')
      if (button && !button.disabled) { setOpen(false); trigger.current?.focus() }
    }}>{children}</div>
  return <div ref={root} className={`action-menu ${className}${compact?' compact-action-menu':''}`} onBlur={blur} onKeyDown={keyDown}>
    <button ref={trigger} className="quiet-button action-menu-trigger" title={label} aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)}>{compact?<MoreHorizontal size={17}/>:<>{title}<ChevronDown size={14}/></>}</button>
    {open&&createPortal(content,trigger.current?.closest('dialog[open]')??document.body)}
  </div>
}
