import { terminateProcessTree, verificationCommand } from '../executors/process-tree'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { VerificationCheck, VerificationReport, VerificationSettings } from '../../shared/contracts'
import type { VerificationModule } from './types'
import { resolveVerificationCommands } from './command-plan'
import { workspaceContentTree } from '../workspace/content-tree'

export class LocalVerificationModule implements VerificationModule {
  private readonly active = new Map<symbol, { runId: string; controller: AbortController }>()

  async verify(workspace: string, settings: VerificationSettings, suggestedCommands: string[] = [], runId = workspace): Promise<VerificationReport> {
    const key = Symbol(); const controller = new AbortController(); const signal = controller.signal
    this.active.set(key, { runId, controller })
    try {
    const startedAt = new Date().toISOString(); const commandPlan = await resolveVerificationCommands(workspace, settings, suggestedCommands)
    const checks: VerificationCheck[] = []
    for (const command of commandPlan.commands) {
      const check = await this.run(workspace, command, settings.timeoutSeconds, signal); signal.throwIfAborted(); checks.push(check)
      if (!check.passed && settings.stopOnFailure) break
    }
    signal.throwIfAborted()
    const commit = await this.gitCommit(workspace, signal)
    const workspaceFingerprint = await this.fingerprint(workspace)
    const status = checks.length === 0 ? 'skipped' : checks.every((check) => check.passed) ? 'passed' : 'failed'
    const contentTree = status === 'failed' ? undefined : await workspaceContentTree(workspace).catch(() => undefined)
    signal.throwIfAborted()
    return { origin: 'foreman-local-verifier', status, passed: status === 'passed', commit, workspaceFingerprint, contentTree, startedAt, completedAt: new Date().toISOString(), checks, commandPlan }
    } finally { this.active.delete(key) }
  }

  cancel(runId?: string): void {
    for (const session of this.active.values()) if (runId === undefined || session.runId === runId) session.controller.abort(new Error('验证已取消'))
  }

  private run(workspace: string, command: string, timeoutSeconds: number, signal: AbortSignal): Promise<VerificationCheck> {
    signal.throwIfAborted()
    return new Promise((resolve) => {
      const started = Date.now(); let output = ''; let settled = false
      const invocation = verificationCommand(command)
      const child = spawn(invocation.command, invocation.args, { cwd: workspace, env: process.env, detached: process.platform !== 'win32', windowsVerbatimArguments: process.platform === 'win32' })
      let stopping: Promise<void> | undefined, timedOut = false
      const terminate = () => { stopping ??= terminateProcessTree(child) }
      signal.addEventListener('abort', terminate, { once: true })
      const append = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-24000) }
      child.stdout?.on('data', append); child.stderr?.on('data', append)
      const timer = setTimeout(() => { timedOut = true; terminate() }, timeoutSeconds * 1000)
      const finish = (exitCode: number | null, passed: boolean, finalOutput = output) => {
        if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener('abort', terminate)
        resolve({ command, exitCode, passed, durationMs: Date.now() - started, output: finalOutput.trim() })
      }
      child.on('error', async error => {
        if (child.pid) { terminate(); await stopping }
        finish(null, false, `${output}\n${error.message}`)
      })
      child.on('close', async code => {
        await stopping
        finish(timedOut ? null : code, !timedOut && !signal.aborted && code === 0, timedOut ? `${output}\n[timeout]` : output)
      })
    })
  }

  private async gitCommit(workspace: string, signal: AbortSignal): Promise<string> {
    const result = await this.run(workspace, 'git rev-parse HEAD', 10, signal)
    return result.passed ? result.output.trim().split('\n').at(-1) ?? 'unknown' : 'unknown'
  }

  private async fingerprint(workspace: string): Promise<string> {
    const hash = createHash('sha256')
    try {
      hash.update(await captureGit(workspace, ['diff', '--binary', '--no-ext-diff', 'HEAD']))
      const untracked = (await captureGit(workspace, ['ls-files', '--others', '--exclude-standard', '-z'])).toString().split('\0').filter(Boolean).sort()
      for (const file of untracked) { hash.update(file); hash.update(await readFile(join(workspace, file))) }
      return hash.digest('hex')
    } catch { return 'unknown' }
  }
}

function captureGit(workspace: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: workspace }); const chunks: Buffer[] = []
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk)); child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`git ${args[0]} exited ${code}`)))
  })
}
