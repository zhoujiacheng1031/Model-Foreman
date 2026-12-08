import { rm } from './helpers/database'
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalVerificationModule } from '../src/main/verification/local-verification'
import { resolveVerificationCommands } from '../src/main/verification/command-plan'
import { ForemanDatabase } from './helpers/database'
import { Orchestrator } from '../src/main/orchestrator'
import { ExecutorRegistry } from '../src/main/executors/registry'
import type { WorkspaceManager } from '../src/main/workspace/types'
import { verificationSkipMessage } from '../src/renderer/src/verification-commands'

const workspaces: string[] = []
async function workspace() { const directory = await mkdtemp(join(tmpdir(), 'foreman-command-plan-test-')); workspaces.push(directory); return directory }
afterEach(async () => { await Promise.all(workspaces.splice(0).map(directory => rm(directory, { recursive: true, force: true }))) })
const defaults = { enabled: true, commands: [], timeoutSeconds: 10, stopOnFailure: true }

describe('LocalVerificationModule', () => {
  it.each([
    { declared: 'pnpm@9.0.0', lock: 'yarn.lock', expected: 'pnpm' },
    { declared: 'npm@10.0.0', lock: 'pnpm-lock.yaml', expected: 'npm' },
    { declared: undefined, lock: 'yarn.lock', expected: 'yarn' },
    { declared: undefined, lock: 'bun.lock', expected: 'bun' }
  ])('discovers scripts using $expected without executing them', async ({ declared, lock, expected }) => {
    const directory = await workspace()
    await writeFile(join(directory, 'package.json'), JSON.stringify({ packageManager: declared, scripts: { test: 'must-not-run' } }))
    await writeFile(join(directory, lock), '')
    expect((await resolveVerificationCommands(directory, defaults)).commands).toEqual([`${expected} run test`])
  })
  it('独立记录命令退出码、输出和总门禁结果', async () => {
    const verification = new LocalVerificationModule()
    const report = await verification.verify(process.cwd(), {
      enabled: true, commands: ['node -e "console.log(\'evidence-ok\')"', 'node -e "process.exit(2)"'],
      timeoutSeconds: 30, stopOnFailure: true
    })

    expect(report.passed).toBe(false)
    expect(report).toMatchObject({ origin: 'foreman-local-verifier', status: 'failed' })
    expect(report.checks).toHaveLength(2)
    expect(report.checks[0]).toMatchObject({ passed: true, exitCode: 0 })
    expect(report.checks[0]?.output).toContain('evidence-ok')
    expect(report.checks[1]).toMatchObject({ passed: false, exitCode: 2 })
    expect(report.commit).toMatch(/^[a-f0-9]{40}$|unknown/)
    expect(report.workspaceFingerprint).toMatch(/^[a-f0-9]{64}$|unknown/)
  })

  it('没有发现门禁时明确记录 skipped 而不是伪装成通过', async () => {
    const report = await new LocalVerificationModule().verify('/tmp', { enabled: false, commands: [], timeoutSeconds: 30, stopOnFailure: true })
    expect(report).toMatchObject({ status: 'skipped', passed: false, checks: [] })
  })

  it('无 package.json 时保存每条被排除的合同命令及原因，准确说明零命令验证', async () => {
    const directory = await workspace()
    const commands = ['python3 -c "print(100)"', 'git diff --check']
    const report = await new LocalVerificationModule().verify(directory, defaults, commands)
    expect(report).toMatchObject({ status: 'skipped', passed: false, checks: [], commandPlan: { mode: 'automatic', commands: [] } })
    expect(report.commandPlan?.excluded.map(item => item.command)).toEqual(commands)
    expect(report.commandPlan?.excluded.every(item => item.reason.includes('显式配置'))).toBe(true)
    expect(verificationSkipMessage(report.commandPlan)).toContain('计划中的验证命令均未纳入执行')
  })

  it('批准前的预览和执行报告解析相同命令，固定命令不会静默吞掉合同检查', async () => {
    const directory = await workspace()
    const database = new ForemanDatabase(':memory:', directory)
    const settings = database.getSettings()
    settings.verification.commands = ['node -e "console.log(100)"']
    database.saveSettings(settings)
    const run = database.createRun({ title: '验证预览', objective: '预览与执行一致', workspace: directory })
    const contract = { version: 1 as const, summary: '验证', assumptions: [], risks: [], steps: [{ id: 's', title: '验证', description: '检查产出', acceptanceCriteria: ['通过'], files: [], verificationCommands: ['git diff --check'], status: 'approved' as const }] }
    const workspaces: WorkspaceManager = { prepare: async () => { throw new Error('Preview must not create a workspace') }, inspect: async () => { throw new Error('Preview must not inspect a diff') }, merge: async () => { throw new Error('Preview must not merge') }, discard: async () => ({}) }
    const orchestrator = new Orchestrator(database, new ExecutorRegistry([]), workspaces, () => {})
    const preview = await orchestrator.previewVerification(run.id, contract)
    const report = await new LocalVerificationModule().verify(directory, settings.verification, contract.steps[0].verificationCommands)
    expect(report.commandPlan).toEqual(preview)
    expect(report.status).toBe('passed')
    expect(report.checks.map(check => check.command)).toEqual(preview.commands)
    expect(preview.excluded).toEqual([{ command: 'git diff --check', reason: expect.stringContaining('固定验证命令') }])
    expect(database.getRun(run.id)?.run.status).toBe('queued')
  })

  it('合并自动发现的项目脚本并去重，同时报告被排除或超出上限的命令', async () => {
    const directory = await workspace()
    await writeFile(join(directory, 'package.json'), JSON.stringify({ scripts: { lint: 'check-lint', test: 'check-test' } }))
    const plan = await resolveVerificationCommands(directory, defaults, ['npm run lint', 'git diff --check', 'npm run lint', ...Array.from({ length: 12 }, (_, index) => `npm run check-${index}`)])
    expect(plan.commands).toHaveLength(12)
    expect(plan.commands[0]).toBe('npm run lint')
    expect(new Set(plan.commands).size).toBe(12)
    expect(plan.excluded).toContainEqual({ command: 'git diff --check', reason: expect.stringContaining('自动验证支持范围') })
    expect(plan.excluded).toContainEqual({ command: 'npm run test', reason: expect.stringContaining('12 条') })
  })

  it('关闭门禁和真正没有发现命令时给出不同说明', async () => {
    const directory = await workspace()
    const disabled = await resolveVerificationCommands(directory, { ...defaults, enabled: false }, ['npm test'])
    expect(disabled).toEqual({ mode: 'disabled', commands: [], excluded: [{ command: 'npm test', reason: '独立验证已关闭。' }] })
    expect(verificationSkipMessage(disabled)).toContain('门禁已关闭')
    const empty = await resolveVerificationCommands(directory, defaults)
    expect(empty.excluded).toEqual([])
    expect(verificationSkipMessage(empty)).toContain('未发现可执行')
  })
})
