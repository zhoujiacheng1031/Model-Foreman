import type { Conversation, ConversationListScope, ConversationManagementCommand } from './conversations'

export function conversationScope(conversation: Conversation): ConversationListScope {
  return conversation.deletedAt ? 'deleted' : conversation.archivedAt ? 'archived' : 'active'
}
export function sortConversations(values: Conversation[]) {
  return [...values].sort((a,b) => Number(!!b.pinnedAt)-Number(!!a.pinnedAt) || (b.pinnedAt??'').localeCompare(a.pinnedAt??'') || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
}
export function applyConversationManagement(current: Conversation, command: ConversationManagementCommand, now: string): Conversation {
  if (current.deletedAt && !['restore','delete'].includes(command.type)) throw new Error('对话已移至回收站，请先恢复')
  const next = { ...current, updatedAt: now, managementVersion: (current.managementVersion??0)+1 }
  switch (command.type) {
    case 'rename': {
      const title = command.title.trim()
      if (!title || title.length > 120 || /[\u0000-\u001f\u007f]/.test(title)) throw new Error('对话名称须为 1–120 个字符，且不能包含换行或控制字符')
      return { ...next, title, renamedAt: now }
    }
    case 'pin':
      if (current.archivedAt) throw new Error('请先恢复归档对话，再设置置顶')
      return { ...next, pinnedAt: command.pinned ? now : undefined }
    case 'archive': return { ...next, archivedAt: command.archived ? now : undefined, pinnedAt: undefined }
    case 'delete': return { ...next, deletedAt: current.deletedAt || now, pinnedAt: undefined }
    case 'restore': return { ...next, deletedAt: undefined, archivedAt: undefined, pinnedAt: undefined }
  }
}
