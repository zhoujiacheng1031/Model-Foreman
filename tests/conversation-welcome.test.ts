import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ConversationWelcome } from '../src/renderer/src/conversation-welcome'

const render = (detail: Parameters<typeof ConversationWelcome>[0]['detail'], ready = true) =>
  renderToStaticMarkup(createElement(ConversationWelcome, { workspace: '/projects/demo', ready, detail }))

describe('conversation welcome visibility', () => {
  it('welcomes a new conversation and a saved conversation with no content', () => {
    expect(render(null)).toContain('demo')
    expect(render({ turns: [], linkedRunIds: [] })).toContain('<h1>')
  })
  it('does not present a continued task as a new conversation', () => {
    expect(render({ turns: [], linkedRunIds: ['delivered-task'] })).toBe('')
  })
  it('does not welcome a conversation with existing messages', () => {
    expect(render({ turns: [{ id:'turn', conversationId:'chat', requestId:'request', text:'保留现有接口', mode:'discuss', status:'completed',
      model:{executor:'codex',model:'fixture-model',effort:'medium',prompt:'',skillMode:'auto',skills:[]},createdAt:'',updatedAt:'' }] })).toBe('')
  })
  it('does not flash a welcome while a selected conversation is being read', () => {
    expect(render(null, false)).toBe('')
    expect(render({ turns: [], linkedRunIds: [] }, false)).toBe('')
  })
})
