import type { ConversationDetail } from '../../shared/conversations'
import { ForemanCat } from './foreman-cat'

/** Linked history is conversation content even when no chat turns were copied. */
export function ConversationWelcome({ workspace, ready, detail }: {
  workspace: string
  ready: boolean
  detail: Pick<ConversationDetail, 'turns' | 'linkedRunIds'> | null
}) {
  if (!ready || detail?.turns.length || detail?.linkedRunIds?.length) return null
  return <div className="conversation-welcome"><ForemanCat size={48} aria-hidden="true"/><h1>想在 {workspace.split(/[\\/]/).filter(Boolean).at(-1)} 中完成什么？</h1></div>
}
