import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { VerificationCommandPlan, VerificationSettings } from '../../shared/contracts'

const unique = (values: string[]) => [...new Set(values.map(value => value.trim()).filter(Boolean))]

// Preview and execution use the same resolver. Resolving never runs a command.
export async function resolveVerificationCommands(workspace: string, settings: VerificationSettings, suggested: string[] = []): Promise<VerificationCommandPlan> {
  const configured = unique(settings.commands)
  const proposed = unique(suggested)
  if (!settings.enabled) return { mode: 'disabled', commands: [], excluded: unique([...configured, ...proposed]).map(command => ({ command, reason: '独立验证已关闭。' })) }

  const excluded: VerificationCommandPlan['excluded'] = []
  let candidates: string[]
  if (configured.length) {
    candidates = configured
    for (const command of proposed) if (!configured.includes(command)) excluded.push({ command, reason: '当前使用固定验证命令，此合同命令未纳入；如需执行，请加入验证门禁设置。' })
  } else {
    candidates = proposed.filter(command => {
      const supported = /^(npm|pnpm|yarn|bun|cargo|go|pytest|python -m pytest|gradle|mvn|dotnet)\b/.test(command) && !/[;&|><`$]/.test(command)
      if (!supported) excluded.push({ command, reason: '不在自动验证支持范围内；如需执行，请在设置 → 验证门禁中显式配置。' })
      return supported
    })
    try {
      const pkg = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8')) as { scripts?: Record<string, string>; packageManager?: string }
      const declared = typeof pkg.packageManager === 'string' ? pkg.packageManager.match(/^(npm|pnpm|yarn|bun)@/)?.[1] : undefined
      let manager = declared ?? 'npm'
      if (!declared) for (const [name, files] of [['pnpm', ['pnpm-lock.yaml']], ['yarn', ['yarn.lock']], ['bun', ['bun.lock', 'bun.lockb']]] as const) {
        if ((await Promise.all(files.map(file => access(join(workspace, file)).then(() => true, () => false)))).some(Boolean)) { manager = name; break }
      }
      candidates.push(...['lint', 'typecheck', 'test', 'build'].filter(name => pkg.scripts?.[name]).map(name => `${manager} run ${name}`))
    } catch { /* Repositories without package.json can still use supported contract commands. */ }
  }
  const all = unique(candidates)
  for (const command of all.slice(12)) excluded.push({ command, reason: '超过每轮最多 12 条验证命令的上限，请调整验证门禁设置。' })
  return { mode: configured.length ? 'configured' : 'automatic', commands: all.slice(0, 12), excluded }
}
