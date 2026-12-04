import type { ConversationDetail, ConversationStreamEvent } from '../../shared/conversations'

/** A delayed poll must not replace a newer stream frame or completed turn. */
export function mergeConversationDetails(current: ConversationDetail | null, incoming: ConversationDetail): ConversationDetail {
  if (!current || current.conversation.id !== incoming.conversation.id) return incoming
  const revisions = { ...incoming.revisions }
  const runs = incoming.runs.map(run => {
    const previous = current.runs.find(value => value.id === run.id)
    if (previous && previous.updatedAt > run.updatedAt) { revisions[run.id] = current.revisions[run.id]; return previous }
    return run
  })
  const metadataNewer=(current.conversation.managementVersion??0)>(incoming.conversation.managementVersion??0)||((current.conversation.managementVersion??0)===(incoming.conversation.managementVersion??0)&&current.conversation.updatedAt>incoming.conversation.updatedAt)
  return { ...incoming, conversation: { ...incoming.conversation, ...((current.conversation.sourceVersion??0)>(incoming.conversation.sourceVersion??0)?{sources:current.conversation.sources,sourceVersion:current.conversation.sourceVersion}:{}), ...(current.conversation.updatedAt>incoming.conversation.updatedAt?{model:current.conversation.model,updatedAt:current.conversation.updatedAt}:{}), ...(metadataNewer?{title:current.conversation.title,renamedAt:current.conversation.renamedAt,pinnedAt:current.conversation.pinnedAt,archivedAt:current.conversation.archivedAt,deletedAt:current.conversation.deletedAt,managementVersion:current.conversation.managementVersion}:{}) }, runs, revisions, turns: incoming.turns.map(turn => {
    const previous = current.turns.find(value => value.id === turn.id)
    return previous && (previous.version ?? 0) > (turn.version ?? 0) ? previous : turn
  }) }
}

export function receiveConversationStream(current: ConversationDetail | null, event: ConversationStreamEvent): ConversationDetail | null {
  if (!current || current.conversation.id !== event.conversationId) return current
  return { ...current, turns: current.turns.map(turn => turn.id === event.turnId && turn.status === 'thinking' && (turn.version ?? 0) < event.version
    ? { ...turn, partialResponse: event.text, version: event.version } : turn) }
}
