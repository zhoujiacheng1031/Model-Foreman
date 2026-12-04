import { describe, expect, it } from 'vitest'
import { ConversationOutputStream, partialConversationMessage } from '../src/main/conversations/stream'
import { mergeConversationDetails, receiveConversationStream } from '../src/renderer/src/conversation-state'
import { ConversationRuntime } from '../src/main/conversations/runtime'
import { ForemanDatabase } from '../src/main/storage/database'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { randomUUID } from 'node:crypto'
import { waitFor } from './helpers/recovery'

describe('主助手公开回复流', () => {
  it('分片的转义、中文与 emoji 解码完整，隐藏 action 与未完成转义', () => {
    const text = '保留旧接口\n“验证” 😀 和 \\ 路径'
    const output = JSON.stringify({ message: text, action: { type: 'reply', secret: '隐藏' } })
    expect(partialConversationMessage(output)).toBe(text)
    expect(partialConversationMessage('{"message":"a\\u4e')).toBe('a')
    expect(partialConversationMessage('{"message":"a\\uD83D')).toBe('a')
    expect(partialConversationMessage('{"action":{"message":"工具内容"}')).toBe('')
    expect(partialConversationMessage('tool output {"message":"命令输出"}')).toBe('')
  })
  it('Claude 文本增量在终稿前展示，思考、工具和子任务内容被忽略', () => {
    const values: string[] = [], stream = new ConversationOutputStream('claude', value => values.push(value))
    const push = (value: unknown) => stream.push(JSON.stringify(value) + '\n')
    push({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
    push({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"message":"正在' } } })
    expect(values).toEqual(['正在'])
    push({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'thinking_delta', thinking: '私有思考' } } })
    push({ type: 'assistant', parent_tool_use_id: 'child', message: { content: [{ type: 'text', text: '{"message":"子任务秘密"}' }] } })
    push({ type: 'user', message: { content: [{ type: 'tool_result', content: '{"message":"日志秘密"}' }] } })
    push({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '检查","action":{"type":"reply"}}' } } })
    expect(values).toEqual(['正在','正在检查'])
  })
  it('Codex 按公开 agent_message 快照更新，分片 NDJSON 和无尾换行都能接收', () => {
    const values: string[] = [], stream = new ConversationOutputStream('codex', value => values.push(value))
    const line = JSON.stringify({ type: 'item.updated', item: { type: 'agent_message', text: '{"message":"执行中' } }) + '\n'
    for (const char of line) stream.push(char)
    stream.push(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', output: '{"message":"不可展示"}' } }) + '\n')
    stream.push(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"message":"执行中，保留文件","action":{"type":"reply"}}' } }))
    stream.finish()
    expect(values).toEqual(['执行中','执行中，保留文件'])
  })
  it('流式回复持久化，停止后迟到文本和操作不会继续应用', async () => {
    const db = new ForemanDatabase(':memory:', '/repo')
    let finish!: (value: { exitCode: number; output: string }) => void
    const registry = new ExecutorRegistry([{ kind: 'codex', probe: async () => ({ installed: true, version: 'test', executable: 'fixture' }), cancel() {}, execute: request => {
      request.emit({ runId: request.runId, phase: 'planning', kind: 'stdout', message: JSON.stringify({ item: { type: 'agent_message', text: '{"message":"正在分析' } }) + '\n' })
      return new Promise(resolve => { finish = resolve })
    } }])
    const events: string[] = []
    const runtime = new ConversationRuntime(db, registry, { startStored: () => { throw Error('不得启动') }, command: async () => { throw Error('不得操作') } }, undefined, undefined, event => events.push(event.text))
    const detail = runtime.create('/repo'), id = detail.conversation.id
    runtime.send({ conversationId: id, requestId: randomUUID(), text: '先分析', mode: 'auto' })
    await waitFor(() => events.length === 1)
    expect(runtime.get(id).turns[0].partialResponse).toBe('正在分析')
    runtime.stopReply(id)
    finish({ exitCode: 0, output: JSON.stringify({ message: '迟到回复', action: { type: 'delegate', title: '错误', objective: '不应执行', workflow: 'standard' } }) })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(runtime.get(id).turns[0]).toMatchObject({ status: 'interrupted', partialResponse: '正在分析' })
    expect(db.listRuns()).toHaveLength(0)
  })
  it('延迟轮询与旧流帧不能覆盖更新文本或已经完成的消息，也不串到另一条对话', () => {
    const db = new ForemanDatabase(':memory:', '/repo'), conversation = db.createConversation('/repo')
    const { turn } = db.beginConversationTurn({ conversationId: conversation.id, requestId: randomUUID(), text: '你好', mode: 'discuss' })
    const base = { conversation, turns: [turn], runs: [], revisions: {} }
    const newer = receiveConversationStream(base, { conversationId: conversation.id, turnId: turn.id, text: '新回复', version: 3 })!
    expect(mergeConversationDetails(newer, base).turns[0].partialResponse).toBe('新回复')
    const completed = { ...base, turns: [{ ...turn, status: 'completed' as const, response: '最终回复', version: 4 }] }
    expect(receiveConversationStream(completed, { conversationId: conversation.id, turnId: turn.id, text: '迟到', version: 5 })?.turns[0].response).toBe('最终回复')
    expect(receiveConversationStream(newer, { conversationId: randomUUID(), turnId: turn.id, text: '其他对话', version: 9 })).toBe(newer)
  })
  it('较旧的轮询不能恢复已移除的来源，也不能覆盖更新的来源版本',()=>{
    const db=new ForemanDatabase(':memory:','/repo'),conversation=db.createConversation('/repo')
    const removed={conversation:{...conversation,sources:[],sourceVersion:2},turns:[],runs:[],revisions:{}}
    const source={id:randomUUID(),name:'reference.md',path:'/snapshot/reference.md',kind:'text' as const,bytes:20,sha256:'a'.repeat(64),addedAt:conversation.createdAt}
    const earlier={...removed,conversation:{...conversation,sources:[source],sourceVersion:1}}
    expect(mergeConversationDetails(removed,earlier).conversation).toMatchObject({sources:[],sourceVersion:2})
  })

})
