import type { SVGProps } from 'react'

/** A seated cat, shared by assistant avatars and the setup mark. */
export function ForemanCat({ size = 24, className = '', ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 48 48" fill="none" className={`foreman-cat ${className}`.trim()} aria-hidden="true" {...props}>
    <path d="M29 39c7.5 0 11-3.4 11-8 0-2.8-1.7-4.7-4.2-4.7" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
    <path d="M15.4 24.5C11.4 27.7 9 32 9 37.4c0 1.5 1.3 2.6 2.8 2.6h17.4c1.5 0 2.8-1.1 2.8-2.6 0-5.4-2.4-9.7-6.4-12.9Z" fill="currentColor" />
    <path d="m12 17-1-9.8c-.1-.8.8-1.3 1.5-.8l6 4.3a13.5 13.5 0 0 1 7 0l6-4.3c.7-.5 1.6 0 1.5.8L32 17c.3 6.8-4 11-10 11s-10.3-4.2-10-11Z" fill="currentColor" />
    <g fill="var(--surface-raised)"><ellipse cx="18" cy="18" rx="1.1" ry="1.5" /><ellipse cx="26" cy="18" rx="1.1" ry="1.5" /><path d="m20.5 22 1.5 1.5 1.5-1.5Z" /></g>
    <path d="M18 31v7m8-7v7" stroke="var(--surface-raised)" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
}
