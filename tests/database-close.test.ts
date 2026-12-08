import { mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ForemanDatabase } from '../src/main/storage/database'

it('closes SQLite handles explicitly, preserves saved data and tolerates repeated close', () => {
  const root = mkdtempSync(join(tmpdir(), 'foreman-close-')), file = join(root, 'state.db'), moved = join(root, 'moved.db')
  const db = new ForemanDatabase(file, root)
  let reopened: ForemanDatabase | undefined
  try {
    const settings = db.getSettings(); settings.onboarding = { version: 1, status: 'skipped' }; db.saveSettings(settings)
    db.close(); db.close()
    renameSync(file, moved)
    reopened = new ForemanDatabase(moved, root)
    expect(reopened.getSettings().onboarding?.status).toBe('skipped')
  } finally { reopened?.close(); db.close(); rmSync(root, { recursive: true, force: true }) }
})
