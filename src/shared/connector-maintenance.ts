import type { ExecutorKind } from './contracts'

export type NativeConnectorKind = Exclude<ExecutorKind, 'custom'>
export interface ConnectorUpdateJob {
  id: string
  status: 'queued' | 'running' | 'verifying' | 'completed' | 'failed'
  queuedAt: string
  startedAt?: string
  finishedAt?: string
  queuePosition?: number
  fromVersion: string
  currentVersion?: string
  exitCode?: number
  message: string
  log: string
}
export interface ConnectorMaintenance {
  kind: NativeConnectorKind
  installed: boolean
  executable: string
  currentVersion: string
  latestVersion?: string
  checkedAt?: string
  status: 'unchecked' | 'update_available' | 'current' | 'newer' | 'unknown_version' | 'check_failed' | 'native' | 'not_installed'
  method: string
  command?: string
  canUpdate: boolean
  blockedReason?: string
  message: string
  job?: ConnectorUpdateJob
}

/** Official documentation and release metadata, never renderer-supplied URLs or commands. */
export const connectorMaintenanceGuides: Record<NativeConnectorKind, { help: string; release?: string; update?: string }> = {
  codex: { help: 'https://developers.openai.com/codex/cli', release: 'https://api.github.com/repos/openai/codex/releases/latest' },
  claude: { help: 'https://code.claude.com/docs/en/setup#update-claude-code', release: 'https://api.github.com/repos/anthropics/claude-code/releases/latest', update: 'update' },
  opencode: { help: 'https://opencode.ai/docs/cli/commands/#upgrade', release: 'https://api.github.com/repos/anomalyco/opencode/releases/latest', update: 'upgrade' },
  gemini: { help: 'https://geminicli.com/docs/get-started/installation/', release: 'https://api.github.com/repos/google-gemini/gemini-cli/releases/latest' },
  antigravity: { help: 'https://antigravity.google/docs/cli/reference', update: 'update' },
  cursor: { help: 'https://cursor.com/docs/cli/installation', update: 'update' },
  zcode: { help: 'https://zcode.z.ai/en/docs/install' }
}

export function maintenanceGuide(kind: ExecutorKind) {
  if (!Object.hasOwn(connectorMaintenanceGuides, kind)) throw new Error('此连接器不支持客户端更新。')
  return connectorMaintenanceGuides[kind as NativeConnectorKind]
}
