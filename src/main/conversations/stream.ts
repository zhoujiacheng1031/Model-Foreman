import type { ExecutorKind } from '../../shared/contracts'

/** Only the first top-level message string is publishable while JSON is incomplete. */
export function partialConversationMessage(source: string): string {
  const start = source.match(/^\s*(?:```json\s*)?\{\s*"message"\s*:\s*"/i)
  if (!start) return ''
  let result = ''
  for (let i = start[0].length; i < source.length; i++) {
    const char = source[i]
    if (char === '"') break
    if (char !== '\\') { if (char.charCodeAt(0) < 32) break; result += char; continue }
    const escaped = source[++i]
    if (escaped === undefined) break
    const escapes: Record<string,string> = { '"': '"', '\\': '\\', '/': '/', n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }
    if (escaped === 'u') {
      const hex = source.slice(i + 1, i + 5)
      if (!/^[a-f0-9]{4}$/i.test(hex)) break
      result += String.fromCharCode(parseInt(hex,16)); i += 4
    } else if (escaped in escapes) result += escapes[escaped]
    else break
  }
  // Never emit a half surrogate pair at a chunk boundary.
  return result.replace(/[\uD800-\uDBFF]$/, '').slice(0,16000)
}

/** Decode public assistant text only; tool output, reasoning and stderr never enter the chat. */
export class ConversationOutputStream {
  private buffer = ''
  private text = ''
  private last = ''
  private readonly blocks = new Map<number, string>()
  constructor(private readonly kind: ExecutorKind, private readonly publish: (message: string) => void) {}
  push(chunk: string) {
    this.buffer += chunk
    if (this.buffer.length > 2_000_000) { this.buffer = ''; return }
    const lines = this.buffer.split(/\r?\n/); this.buffer = lines.pop() ?? ''
    for (const line of lines) this.frame(line)
  }
  finish() { if (this.buffer.trim()) this.frame(this.buffer); this.buffer = '' }
  private frame(line: string) {
    let value: any
    try { value = JSON.parse(line) } catch { return }
    if (!value || typeof value !== 'object' || value.is_error || value.error || value.parent_tool_use_id) return
    if (this.kind === 'codex' || this.kind === 'custom') {
      if (value.item?.type === 'agent_message' && typeof value.item.text === 'string') this.text = value.item.text
      else if (value.type === 'response.output_text.delta' && typeof value.delta === 'string') this.text += value.delta
      else return
    } else if (this.kind === 'claude') {
      const event = value.type === 'stream_event' ? value.event : undefined
      if (event?.type === 'content_block_start' && event.content_block?.type === 'text') this.blocks.set(event.index, event.content_block.text ?? '')
      else if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && typeof event.delta.text === 'string' && this.blocks.has(event.index)) this.blocks.set(event.index, this.blocks.get(event.index)! + event.delta.text)
      else if (value.type === 'assistant' && Array.isArray(value.message?.content)) this.text = value.message.content.filter((block: any) => block?.type === 'text' && typeof block.text === 'string').map((block: any) => block.text).join('')
      else if (value.type === 'result' && typeof value.result === 'string') this.text = value.result
      else return
      if (event) this.text = [...this.blocks.values()].join('')
    } else if (this.kind === 'opencode' && value.type === 'text' && typeof value.part?.text === 'string') this.text += value.part.text
    else if (this.kind === 'cursor' && value.type === 'result' && typeof value.result === 'string') this.text = value.result
    else if (this.kind === 'gemini' && typeof value.response === 'string') this.text = value.response
    else if (this.kind === 'zcode' && typeof value.response === 'string') this.text = value.response
    else if (this.kind === 'antigravity' && value.event === 'result' && value.result?.status === 'SUCCESS' && typeof value.result.response === 'string') this.text = value.result.response
    else return
    this.text = this.text.slice(0,100000)
    const publicText = partialConversationMessage(this.text)
    if (publicText && publicText !== this.last) { this.last = publicText; this.publish(publicText) }
  }
}
