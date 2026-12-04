import { realpath, stat, mkdir, writeFile, chmod } from 'node:fs/promises'
import { join, resolve, isAbsolute, win32 } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import type { ExecutorKind, ConnectorLoginResult } from '../shared/contracts'
import { maintenanceGuide, type ConnectorMaintenance, type ConnectorUpdateJob, type NativeConnectorKind } from '../shared/connector-maintenance'
import { executorLabel } from '../shared/executors'
import { buildCliEnvironment } from './executors/cli-environment'
import { resolveExecutable } from './executors/executable-locator'
import { shQuote, cmdQuote, launchTerminal } from './connector-login'

interface Dependencies {
  probe(kind: ExecutorKind): Promise<{ installed: boolean; executable: string; version: string }>
  busy(): boolean
  fetch?: typeof fetch
  realpath?: (path: string) => Promise<string>
  findCommand?: (command: string, env: NodeJS.ProcessEnv) => string
  launch?: typeof launchTerminal
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  run?: (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, output: (text: string) => void) => Promise<number>
}
interface Command { executable: string; args: string[]; label: string }

export function parseConnectorVersion(text: string): { parts: number[]; preview: boolean; text: string } | undefined {
  const match = text.match(/(?:^|[^\d])v?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?/)
  if (!match) return
  const parts = match.slice(1,4).map(Number)
  if (parts.some(n => !Number.isSafeInteger(n))) return
  return { parts, preview: Boolean(match[4]), text: `${parts.join('.')}${match[4] ?? ''}` }
}
export function compareConnectorVersions(current: string, latest: string): number | undefined {
  const a = parseConnectorVersion(current), b = parseConnectorVersion(latest)
  if (!a || !b || b.preview) return
  for (let i=0;i<3;i++) if (a.parts[i] !== b.parts[i]) return a.parts[i] < b.parts[i] ? -1 : 1
  return a.preview ? -1 : 0
}

/** Only plans derived from the locally probed installation can reach the terminal. */
export class ConnectorMaintenanceService {
  private readonly launching = new Set<ExecutorKind>()
  private readonly jobs = new Map<ExecutorKind, { state: ConnectorMaintenance; job: ConnectorUpdateJob; workspace: string; env: NodeJS.ProcessEnv }>()
  private readonly queue: ExecutorKind[] = []
  private processing = false
  private readonly idleWaiters: Array<() => void> = []
  private readonly checked = new Map<ExecutorKind, ConnectorMaintenance>()
  constructor(private readonly directory: string, private readonly deps: Dependencies) {}
  helpUrl(kind: ExecutorKind) { return maintenanceGuide(kind).help }
  isUpdating(kind: ExecutorKind) { return ['running','verifying'].includes(this.jobs.get(kind)?.job.status ?? '') }
  hasPendingUpdates() { return this.processing || this.queue.length > 0 }
  whenIdle(): Promise<void> { return this.hasPendingUpdates() ? new Promise(resolve=>this.idleWaiters.push(resolve)) : Promise.resolve() }
  private jobView(kind: ExecutorKind): ConnectorUpdateJob | undefined {
    const value = this.jobs.get(kind)
    if (!value) return
    let log = value.job.log.replace(/\u001b\[[0-9;?]*[A-Za-z]/g,'').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'')
    let message = value.job.message
    for (const [name,secret] of Object.entries(value.env)) if (/key|token|password|secret/i.test(name) && secret && secret.length >= 5) { log = log.replaceAll(secret,'••••'); message = message.replaceAll(secret,'••••') }
    return { ...value.job, log:log.slice(-32000), message, queuePosition: value.job.status === 'queued' ? Math.max(1,this.queue.indexOf(kind) + 1) : undefined }
  }
  private async plan(kind: ExecutorKind) {
    const guide = maintenanceGuide(kind), capability = await this.deps.probe(kind)
    const env = buildCliEnvironment(this.deps.env ?? process.env, [capability.executable])
    const actual = capability.installed ? await (this.deps.realpath ?? realpath)(capability.executable).catch(() => capability.executable) : capability.executable
    const path = `${actual}\n${capability.executable}`.replaceAll('\\','/').toLowerCase()
    const find = (command: string) => (this.deps.findCommand ?? resolveExecutable)(command, env)
    let method = '原生更新器', command: Command | undefined
    const manager = (name: string, args: string[], label: string) => { const executable = find(name); if (isAbsolute(executable) || win32.isAbsolute(executable)) command = { executable, args, label } }
    if (!capability.installed) method = '尚未安装'
    else if (path.includes('.app/')) method = '随桌面客户端更新'
    else if (/\/(?:cellar|caskroom)\//.test(path)) {
      method = 'Homebrew'
      const formula = { codex:'codex',claude:path.includes('claude-code@latest')?'claude-code@latest':'claude-code',opencode:'opencode',gemini:'gemini-cli' }[kind as 'codex'|'claude'|'opencode'|'gemini']
      if (formula) manager('brew', ['upgrade', ...(kind === 'codex' ? ['--cask'] : []), formula], `brew upgrade ${kind === 'codex' ? '--cask ' : ''}${formula}`)
    } else if (kind === 'claude' && path.includes('/microsoft/winget/')) {
      method = 'WinGet'; manager('winget', ['upgrade','--id','Anthropic.ClaudeCode','--exact'], 'winget upgrade --id Anthropic.ClaudeCode --exact')
    } else if (kind === 'codex' || kind === 'gemini') {
      const pkg = kind === 'codex' ? '@openai/codex@latest' : '@google/gemini-cli@latest'
      if (/\/(?:\.bun|\.pnpm|pnpm)\//.test(path)) method = '其他包管理器 · 按官方说明更新'
      else if (/\/node_modules\/|\/npm\//.test(path)) { method = 'npm'; manager('npm', ['install','-g',pkg], `npm install -g ${pkg}`) }
      else method = '手动安装 · 按官方说明更新'
    } else if (guide.update) command = { executable: capability.executable, args: [guide.update], label: `${{claude:'claude',opencode:'opencode',cursor:'agent',antigravity:'agy'}[kind as 'claude'|'opencode'|'cursor'|'antigravity']} ${guide.update}` }
    else method = '官方客户端 / 下载页'
    const blockedReason = this.deps.busy() ? '有任务、主对话或连接检测正在执行，请完成后再更新客户端。' : this.launching.has(kind) ? '正在打开更新入口。' : undefined
    const state: ConnectorMaintenance = { kind: kind as NativeConnectorKind, installed: capability.installed, executable: capability.executable, currentVersion: capability.version || '版本未知', status: capability.installed ? guide.release ? 'unchecked' : 'native' : 'not_installed', method, command: command?.label, canUpdate: Boolean(command) && !blockedReason, blockedReason, message: !capability.installed ? '先按官方说明安装，再重新检测。' : command ? '点击“更新客户端”后会排队执行，并显示日志与版本复查结果。' : '请通过官方安装渠道或客户端的更新入口完成更新。' }
    return { state, command, env, guide }
  }
  async inspect(kind: ExecutorKind, checkLatest = false): Promise<ConnectorMaintenance> {
    maintenanceGuide(kind)
    const active = this.jobs.get(kind)
    if (active && ['queued','running','verifying'].includes(active.job.status)) return { ...active.state, canUpdate: false, job: this.jobView(kind) }
    const { state, guide } = await this.plan(kind)
    state.job = this.jobView(kind)
    const previous = this.checked.get(kind)
    if (!checkLatest && previous?.currentVersion === state.currentVersion && previous.executable === state.executable) return { ...previous, ...state, status: previous.status, latestVersion: previous.latestVersion, checkedAt: previous.checkedAt, message: previous.message }
    if (!checkLatest || !state.installed) return state
    if (!guide.release) return { ...state, message: '此客户端由原生更新器或官方下载页提供更新，请使用下方更新入口。' }
    try {
      const response = await (this.deps.fetch ?? fetch)(guide.release, { signal: AbortSignal.timeout(8000), redirect: 'error', headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Model-Foreman' } })
      if (!response.ok) throw Error('Release metadata unavailable')
      const data: unknown = await response.json()
      const tag = data && typeof data === 'object' && 'tag_name' in data ? String(data.tag_name) : ''
      const latest = parseConnectorVersion(tag)
      if (!latest || latest.preview || data && typeof data === 'object' && ('prerelease' in data && data.prerelease === true || 'draft' in data && data.draft === true)) throw Error('Invalid stable release')
      const comparison = compareConnectorVersions(state.currentVersion, latest.text)
      const result: ConnectorMaintenance = { ...state, latestVersion: latest.text, checkedAt: new Date().toISOString(), status: comparison === undefined ? 'unknown_version' : comparison < 0 ? 'update_available' : comparison === 0 ? 'current' : 'newer', message: comparison === undefined ? '已查到官方发布版本，但本机版本无法比较。' : comparison < 0 ? '官方发布了较新的版本，可按当前安装渠道更新。' : comparison === 0 ? '当前版本与官方公开发布一致。' : '本机版本高于公开稳定发布，请按当前客户端渠道管理更新。' }
      this.checked.set(kind,result); return result
    } catch { const result: ConnectorMaintenance = { ...state, status: 'check_failed', checkedAt: new Date().toISOString(), message: '更新检查未完成，请检查网络或稍后重试；仍可查看官方更新说明。' }; this.checked.set(kind,result); return result }
  }
  async copyCommand(kind: ExecutorKind): Promise<string> {
    const { command } = await this.plan(kind)
    if (!command) throw Error('此安装方式请使用官方更新入口。')
    return command.label
  }
  async update(kind: ExecutorKind, workspace: string): Promise<ConnectorMaintenance> {
    maintenanceGuide(kind)
    const existing = this.jobs.get(kind)
    if (existing && ['queued','running','verifying'].includes(existing.job.status)) return this.inspect(kind)
    const { state, command, env } = await this.plan(kind)
    if (state.blockedReason) throw Error(state.blockedReason)
    if (!command) throw Error('此安装方式请使用官方更新入口。')
    const cwd = resolve(workspace)
    if (!(await stat(cwd)).isDirectory()) throw Error('更新工作目录必须是文件夹。')
    // Recheck after asynchronous probing so two rapid clicks cannot enqueue duplicate jobs.
    const current = this.jobs.get(kind)
    if (current && ['queued','running','verifying'].includes(current.job.status)) return this.inspect(kind)
    this.jobs.set(kind,{ state, env, workspace: cwd, job: { id:randomUUID(),status:'queued',queuedAt:new Date().toISOString(),fromVersion:state.currentVersion,message:'已加入更新队列。',log:'' } })
    this.queue.push(kind); this.checked.delete(kind); void this.processQueue()
    return this.inspect(kind)
  }
  private async processQueue() {
    if (this.processing) return
    this.processing = true
    try { while (this.queue.length) {
      const kind = this.queue.shift()!, entry = this.jobs.get(kind)!
      try {
        entry.job.status='running'; entry.job.startedAt=new Date().toISOString(); entry.job.message='正在准备更新客户端…'
        const { command, env } = await this.plan(kind)
        if (this.deps.busy()) throw Error('有任务、主对话或连接检测正在执行，请完成后重试。')
        if (!command) throw Error('客户端安装方式已改变，请重新检测后按官方方式更新。')
        entry.env = env; entry.job.status='running'; entry.job.startedAt=new Date().toISOString(); entry.job.message='正在更新客户端…'
        const code = await (this.deps.run ?? ((...args) => runUpdate(...args,this.deps.platform ?? process.platform)))(command.executable,command.args,entry.workspace,env,text=>{ entry.job.log=(entry.job.log+text).slice(-64000) })
        entry.job.exitCode=code
        if (code !== 0) throw Error(`更新命令退出码 ${code}。请查看日志，或在终端中重试。`)
        entry.job.status='verifying'; entry.job.message='更新命令已结束，正在重新检测本机版本…'
        const capability = await this.deps.probe(kind)
        if (!capability.installed) throw Error('更新后未检测到客户端，请查看日志并重新检测。')
        entry.job.currentVersion=capability.version; entry.job.status='completed'; entry.job.message=capability.version===entry.job.fromVersion?'更新命令完成，本机版本未改变；可能已符合当前更新渠道。':parseConnectorVersion(capability.version)?`更新命令完成，已重新检测到版本：${capability.version}。`:'更新命令完成，但本机版本暂无法确认，请重新检测。'
      } catch (error) { entry.job.status='failed'; entry.job.message=error instanceof Error?error.message:'更新未完成，请查看日志并重试。' }
      finally { entry.job.finishedAt=new Date().toISOString(); this.checked.delete(kind) }
    } } finally { this.processing=false; for(const resolve of this.idleWaiters.splice(0))resolve() }
  }
  async openTerminal(kind: ExecutorKind, workspace: string): Promise<ConnectorLoginResult> {
    if (['queued','running','verifying'].includes(this.jobs.get(kind)?.job.status ?? '')) throw Error('客户端已在更新队列中，请等待结果。')
    if (this.launching.has(kind)) throw Error('正在打开更新入口，请稍候。')
    this.launching.add(kind)
    try {
      const { state, command, env } = await this.plan(kind)
      if (this.deps.busy()) throw Error('有任务、主对话或连接检测正在执行，请完成后再更新客户端。')
      if (!state.installed || !command) throw Error('此安装方式请使用官方更新入口。')
      const cwd = resolve(workspace)
      if (!(await stat(cwd)).isDirectory()) throw Error('更新工作目录必须是文件夹。')
      const launch = this.deps.launch ?? launchTerminal, platform = this.deps.platform ?? process.platform
      if (platform === 'win32') await launch(env.ComSpec || env.COMSPEC || 'cmd.exe', ['/d','/s','/k', `"${[command.executable,...command.args].map(cmdQuote).join(' ')}"`], cwd, env)
      else {
        await mkdir(this.directory,{recursive:true})
        const script = join(this.directory, `${kind}-${randomUUID()}.command`)
        await writeFile(script, updateScript(command.executable,command.args,cwd,env.PATH ?? '',executorLabel(kind)),{mode:0o700}); await chmod(script,0o700)
        await launch(platform === 'darwin' ? '/usr/bin/open' : 'x-terminal-emulator', platform === 'darwin' ? ['-a','Terminal',script] : ['-e','/bin/bash',script], cwd, env)
      }
      return { opened: true, route:'terminal', message:'已打开更新终端。请查看终端结果，完成后返回点击“重新检测客户端”；打开终端不代表已更新成功。' }
    } finally { this.launching.delete(kind) }
  }
}
function runUpdate(command:string,args:string[],cwd:string,env:NodeJS.ProcessEnv,output:(text:string)=>void,platform:NodeJS.Platform):Promise<number> {
  const cmdFile = platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)
  const child = spawn(cmdFile ? env.ComSpec || env.COMSPEC || 'cmd.exe' : command, cmdFile ? ['/d','/s','/c',`"${[command,...args].map(cmdQuote).join(' ')}"`] : args,{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']})
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
  child.stdout.on('data',output); child.stderr.on('data',output)
  return new Promise((done,reject)=>{child.once('error',reject);child.once('close',code=>done(code??1))})
}
export function updateScript(executable:string,args:string[],cwd:string,path:string,name:string) {
  return `#!/usr/bin/env bash\nset -u\ncd ${shQuote(cwd)} || exit 1\nexport PATH=${shQuote(path)}\nprintf '%s\\n' ${shQuote(`Model Foreman · ${name} 更新`)}\n${[executable,...args].map(shQuote).join(' ')}\nupdate_status=$?\nprintf '\\n%s\\n' '更新命令已结束。请查看上方结果，返回 Foreman 重新检测客户端版本。'\nprintf '%s' '按回车关闭此终端…'\nread -r _foreman_update_close\nexit "$update_status"\n`
}
