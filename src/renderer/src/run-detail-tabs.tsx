import type { RunDetailTab } from './run-presentation'
import { useEffect, useRef } from 'react'

const tabs: { key: RunDetailTab; label: string }[] = [
  { key: 'overview', label: '概览' }, { key: 'plan', label: '计划' },
  { key: 'evidence', label: '变更' }, { key: 'verification', label: '验证' },
  { key: 'delivery', label: '交付' }, { key: 'resources', label: '资源' },
  { key: 'logs', label: '日志' }
]

export function RunDetailTabs({ active, panelId, onSelect }: { active: RunDetailTab; panelId: string; onSelect: (tab: RunDetailTab) => void }) {
  const navigation = useRef<HTMLDivElement>(null)
  useEffect(() => { navigation.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'}) }, [active, panelId])
  return <div ref={navigation} className="run-detail-tabs" role="tablist" aria-label="当前运行详情">
    {tabs.map(({ key, label }, index) => <button type="button" role="tab" key={key}
      id={`${panelId}-tab-${key}`} aria-controls={panelId} aria-selected={active === key}
      tabIndex={active === key ? 0 : -1} onClick={() => onSelect(key)}
      onKeyDown={event => {
        const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
          : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1
        if (next < 0) return
        event.preventDefault()
        onSelect(tabs[next].key)
        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
      }}>{label}</button>)}
  </div>
}
