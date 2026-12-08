import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProcessExecutor, preflightTimeoutMessage } from '../src/main/executors/process-executor'
import type { ExecuteRequest } from '../src/main/executors/types'

class CliHarness extends ProcessExecutor {
  execute(command: string, request: ExecuteRequest) { return this.runProcess(command, [], request) }
  executeNode(script: string, request: ExecuteRequest) { return this.runProcess(process.execPath, ['-e', script], request) }
  protected extractOutput(raw: string) { return raw.trim() }
}

describe('ProcessExecutor GUI environment', () => {
  it('preserves UTF-8 characters split across subprocess stdout chunks', async () => {
    const events: string[] = []
    const request: ExecuteRequest = { runId: 'unicode-stream', role: 'planner', model: 'test', effort: 'low', prompt: '', workspace: tmpdir(), emit: event => { if (event.kind === 'stdout') events.push(event.message) } }
    const result = await new CliHarness().executeNode('const b=Buffer.from("中文😀");process.stdout.write(b.subarray(0,2));setTimeout(()=>process.stdout.write(b.subarray(2,7)),20);setTimeout(()=>process.stdout.write(b.subarray(7)),40)', request)
    expect(result.output).toBe('中文😀')
    expect(events.join('')).toBe('中文😀')
    expect(events.join('')).not.toContain('�')
  })
  it('rejects a cancelled real subprocess even when its SIGTERM handler exits successfully', async () => {
    if (process.platform === 'win32') return
    const harness = new CliHarness()
    let ready: () => void = () => {}
    const started = new Promise<void>((resolve) => { ready = resolve })
    const request: ExecuteRequest = { runId: 'cancel-zero', role: 'implementer', model: 'test', effort: 'low', prompt: '', workspace: tmpdir(), emit(event) { if (event.message.includes('ready')) ready() } }
    const execution = harness.executeNode('process.on("SIGTERM",()=>process.exit(0)); console.log("ready"); setInterval(()=>{},1000)', request)
    const rejected = expect(execution).rejects.toThrow('已取消')
    await started; harness.cancel(request.runId); await rejected
  })

  it('retains throttling and retry delay when a real CLI-style preflight exceeds its timeout, without exposing raw output', () => {
    const output = 'Authorization: Bearer secret-test-value\nstream disconnected - retrying sampling request (1/5 in 395.998577709s)... sampling_error=exceeded retry limit, last status: 429 Too Many Requests'
    const message = preflightTimeoutMessage(output)
    expect(message).toContain('HTTP 429'); expect(message).toContain('396 秒'); expect(message).toContain('45 秒')
    expect(message).not.toContain('secret-test-value'); expect(message).not.toContain('Authorization')
    expect(preflightTimeoutMessage('ordinary startup chatter')).toContain('API 预检超时')
  })

  it('runs an env-node CLI when the desktop PATH is minimal', async () => {
    const home = await mkdtemp(join(tmpdir(), 'foreman-gui-env-'))
    const cliDirectory = join(home, '.local', 'bin')
    const nodeDirectory = join(home, '.nvm', 'versions', 'node', 'v22.0.0', 'bin')
    await Promise.all([mkdir(cliDirectory, { recursive:true }), mkdir(nodeDirectory, { recursive:true })])
    const windows = process.platform === 'win32'
    const cli = join(cliDirectory, windows ? 'codex.cmd' : 'codex')
    const node = join(nodeDirectory, windows ? 'node.cmd' : 'node')
    const script = join(cliDirectory, 'cli.cjs')
    await writeFile(script, 'console.log("runtime-ok")')
    await writeFile(cli, windows ? `@node "${script}"\r\n` : '#!/usr/bin/env node\nconsole.log("runtime-ok")\n')
    await writeFile(node, windows ? `@"${process.execPath}" %*\r\n` : '#!/bin/sh\nprintf \'runtime-ok\\n\'\n')
    await Promise.all([chmod(cli, 0o755), chmod(node, 0o755)])

    const previous = { HOME:process.env.HOME, PATH:process.env.PATH }
    process.env.HOME = home; process.env.PATH = windows ? join(process.env.SystemRoot ?? 'C:\\Windows','System32') : '/usr/bin:/bin'
    try {
      const request: ExecuteRequest = {
        runId:'gui-path', role:'planner', model:'test', effort:'medium', prompt:'', workspace:home, emit:()=>{}
      }
      await expect(new CliHarness().execute(cli, request)).resolves.toMatchObject({ output:'runtime-ok', exitCode:0 })
    } finally {
      if (previous.HOME === undefined) delete process.env.HOME; else process.env.HOME = previous.HOME
      if (previous.PATH === undefined) delete process.env.PATH; else process.env.PATH = previous.PATH
      await rm(home, { recursive:true, force:true })
    }
  })

  it('does not present the non-fatal Codex model refresh timeout as a task error', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'foreman-codex-warning-'))
    const script = join(folder, 'warning.cjs'), windows = process.platform === 'win32'
    const cli = windows ? join(folder, 'codex-warning.cmd') : script
    await writeFile(script, '#!/usr/bin/env node\nconsole.error("2026-08-12T08:46:18Z ERROR codex_models_manager::manager: failed to refresh available models: timeout waiting for child process to exit");console.log("ok")\n')
    if (windows) await writeFile(cli, `@"${process.execPath}" "${script}" %*\r\n`)
    await chmod(cli, 0o755)
    const events: Array<{kind:string;message:string}> = []
    try {
      const request: ExecuteRequest = { runId:'warning', role:'planner', model:'test', effort:'medium', prompt:'', workspace:folder, emit:(event)=>events.push(event) }
      await expect(new CliHarness().execute(cli, request)).resolves.toMatchObject({ output:'ok', exitCode:0 })
      expect(events).toContainEqual(expect.objectContaining({ kind:'status', message:'Codex 后台模型列表刷新超时；当前任务仍在继续。' }))
      expect(events.some((event) => event.kind === 'stderr' && event.message.includes('codex_models_manager'))).toBe(false)
    } finally { await rm(folder, { recursive:true, force:true }) }
  })
})
