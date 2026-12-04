import { useLayoutEffect, useState } from 'react'
import { Moon, Sun } from 'lucide-react'

export type Theme = 'light' | 'dark'
export const THEME_STORAGE_KEY = 'foreman.appearance'
type ThemeStorage = Pick<Storage, 'getItem' | 'setItem'>

export function readTheme(storage?: ThemeStorage): Theme {
  try { return storage?.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark' } catch { return 'dark' }
}

export function saveTheme(storage: ThemeStorage | undefined, theme: Theme): boolean {
  try { if (!storage) return false; storage.setItem(THEME_STORAGE_KEY, theme); return true } catch { return false }
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    try { return readTheme(window.localStorage) } catch { return 'dark' }
  })
  const [saved, setSaved] = useState(true)
  useLayoutEffect(() => {
    applyTheme(theme)
  }, [theme])
  useLayoutEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY || event.key === null) {
        setTheme(event.newValue === 'light' ? 'light' : 'dark')
        setSaved(true)
      }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  const changeTheme = (next: Theme) => {
    setTheme(next)
    try { setSaved(saveTheme(window.localStorage, next)) } catch { setSaved(false) }
  }
  return { theme, changeTheme, saved }
}

export function ThemeSwitcher({ theme, onChange, saved }: { theme: Theme; onChange: (theme: Theme) => void; saved: boolean }) {
  return <div className="appearance-control">
    <span className="appearance-label">外观</span>
    <div className="theme-switcher" role="group" aria-label="界面主题">
      <button type="button" title="白天主题" aria-label="白天主题" aria-pressed={theme === 'light'} onClick={() => onChange('light')}><Sun size={17} /><span>白天</span></button>
      <button type="button" title="黑夜主题" aria-label="黑夜主题" aria-pressed={theme === 'dark'} onClick={() => onChange('dark')}><Moon size={17} /><span>黑夜</span></button>
    </div>
    {!saved && <small className="theme-save-note" role="status">本次窗口已生效，外观偏好暂未保存。</small>}
  </div>
}
