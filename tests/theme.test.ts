import { describe, expect, it } from 'vitest'
import { readTheme, saveTheme, THEME_STORAGE_KEY } from '../src/renderer/src/theme'

describe('local appearance preference', () => {
  it('restores each explicit choice and defaults safely when missing or invalid', () => {
    const values = new Map<string, string>()
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
    expect(readTheme(storage)).toBe('dark')
    expect(saveTheme(storage, 'light')).toBe(true)
    expect(readTheme(storage)).toBe('light')
    expect(saveTheme(storage, 'dark')).toBe(true)
    expect(readTheme(storage)).toBe('dark')
    values.set(THEME_STORAGE_KEY, 'unknown')
    expect(readTheme(storage)).toBe('dark')
  })

  it('keeps the window usable and reports an unsaved preference when storage is unavailable', () => {
    const storage = { getItem: () => { throw Error('blocked') }, setItem: () => { throw Error('quota') } }
    expect(readTheme(storage)).toBe('dark')
    expect(saveTheme(storage, 'light')).toBe(false)
    expect(readTheme()).toBe('dark')
    expect(saveTheme(undefined, 'dark')).toBe(false)
  })
})
