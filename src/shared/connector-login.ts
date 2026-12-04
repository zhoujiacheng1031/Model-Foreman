import type { ExecutorKind, ModelCapabilityScan } from './contracts'

export const connectorLoginGuides = {
  codex:{ route:'terminal', args:['login'], command:'codex login', helpUrl:'https://developers.openai.com/codex/auth' },
  claude:{ route:'terminal', args:['auth','login'], command:'claude auth login', helpUrl:'https://code.claude.com/docs/en/authentication' },
  opencode:{ route:'terminal', args:['auth','login'], command:'opencode auth login', helpUrl:'https://opencode.ai/docs/cli/commands/#auth' },
  gemini:{ route:'terminal', args:[], command:'gemini', helpUrl:'https://geminicli.com/docs/get-started/authentication/' },
  antigravity:{ route:'terminal', args:['acp','--login'], command:'agy acp --login', helpUrl:'https://antigravity.google/docs/install?tab=cli' },
  cursor:{ route:'terminal', args:['login'], command:'agent login', helpUrl:'https://cursor.com/docs/cli/reference/authentication' },
  zcode:{ route:'desktop', args:[], command:'在 ZCode 客户端中登录', helpUrl:'https://zcode.z.ai/en/docs/install' }
} as const

export function connectorLoginGuide(kind: ExecutorKind) {
  if (typeof kind !== 'string' || !Object.hasOwn(connectorLoginGuides,kind)) throw new Error('此连接器不支持原生登录，请在连接器中配置 API。')
  return connectorLoginGuides[kind as keyof typeof connectorLoginGuides]
}

/** Installation links stay in the same allowlist as native login routes. */
export function connectorInstallHelpUrl(kind: ExecutorKind): string {
  connectorLoginGuide(kind)
  return {
    codex: 'https://developers.openai.com/codex/cli',
    claude: 'https://code.claude.com/docs/en/setup',
    antigravity: 'https://antigravity.google/download',
    cursor: 'https://cursor.com/docs/cli/overview',
    opencode: 'https://opencode.ai/docs/',
    gemini: 'https://geminicli.com/docs/get-started/installation/',
    zcode: 'https://zcode.z.ai/en/docs/install'
  }[kind as Exclude<ExecutorKind, 'custom'>]
}

export function connectorDesktopHelpUrl(kind: ExecutorKind): string {
  connectorLoginGuide(kind)
  const urls = { codex:'https://developers.openai.com/codex/app',claude:'https://claude.ai/download',opencode:'https://opencode.ai/download',antigravity:'https://antigravity.google/download',cursor:'https://cursor.com/downloads',zcode:'https://zcode.z.ai/en/docs/install' }
  if (kind === 'gemini') throw Error('此连接器没有独立桌面客户端。')
  return urls[kind as keyof typeof urls]
}

/** Historical failures can request login, but cannot prove the current account is signed in. */
export function connectorNeedsLogin(kind: ExecutorKind, scan: ModelCapabilityScan | null): boolean {
  return scan?.models.some(model => model.kind === kind && model.availability !== 'available' &&
    (model.checks?.some(check => !check.available && check.category === 'authentication') ||
      !model.checks?.length && /authentication|not logged in|login required|请.*登录|未登录/i.test(model.message))) ?? false
}
