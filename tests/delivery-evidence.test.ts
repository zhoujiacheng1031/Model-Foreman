import { rmSync } from './helpers/database'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DeliveryService } from '../src/main/delivery'
import { approved, recoveryFixture, report, step, waitFor } from './helpers/recovery'

it('提交 hook 改变已验证内容时，在修改源分支前再次拒绝合并并保留现场', async () => {
  const f = await recoveryFixture([step('a')])
  try {
    f.db.updateRun(f.id, { executionPolicy: { maxParallelAgents: 1, agents: [] } })
    const orchestrator = f.createOrchestrator({ kind: 'codex', probe: async () => ({ installed: true, executable: 'fixture', version: 'test' }), cancel() {},
      execute: async request => {
        if (request.role === 'implementer') writeFileSync(join(request.workspace, 'a.txt'), 'a')
        return { exitCode: 0, output: JSON.stringify(request.role === 'reviewer' ? approved : report('a')) }
      } })
    orchestrator.approve(f.id)
    await waitFor(() => f.read().status === 'completed')
    const sourceHead = f.git('rev-parse', 'HEAD')
    writeFileSync(join(f.root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nprintf altered > a.txt\ngit add a.txt\n', { mode: 0o755 })
    await expect(new DeliveryService(f.db, f.manager, () => {}).merge(f.id)).rejects.toThrow('变化')
    expect(f.git('rev-parse', 'HEAD')).toBe(sourceHead)
    expect(f.read().resolution).toBe('open')
  } finally { rmSync(f.root, { recursive: true, force: true }) }
}, 20_000)
