import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { ChevronDown } from 'lucide-react'

/** Retain the native popup and keyboard behavior while allowing the selected label to wrap. */
export function ReadableSelect({ children, disabled, title, ...props }: Omit<ComponentProps<'select'>, 'multiple' | 'size'>) {
  const ref = useRef<HTMLSelectElement>(null)
  const [label, setLabel] = useState('')
  useLayoutEffect(() => { setLabel(ref.current?.selectedOptions[0]?.textContent ?? '') }, [props.value, children])
  return <span className="readable-select" data-disabled={disabled || undefined}>
    <span className="readable-select-value" aria-hidden="true">{label || '请选择'}</span>
    <ChevronDown size={14} aria-hidden="true"/>
    <select {...props} ref={ref} disabled={disabled} title={title ?? label}>{children}</select>
  </span>
}
