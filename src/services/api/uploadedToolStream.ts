import { createId } from '../../utils/id.js'
import { dsmlPrefixLength, dsmlStart, parseDsmlCalls } from './dsml.js'
import type { ClientToolDefinition, MessageStreamEvent } from './types.js'
import { ApiError } from './client.js'

export class UploadedToolFormatError extends ApiError {
  constructor() {
    super('protocol', '模型返回的绘图指令不完整或与当前步骤不符，请重试。')
  }
}

/** Some model responses serialize a tool call in a text block. Only a whole, allowed
 * assistant call can enter the native tool path. Never publish its text to chat. */
export async function* uploadedToolStream(
  events: AsyncIterable<MessageStreamEvent>,
  tools: ClientToolDefinition[]
): AsyncGenerator<MessageStreamEvent> {
  let pending = ''
  let envelope: string[] | undefined
  let hasProse = false
  let nativeCall = false
  let maxIndex = -1

  function visibleText(chunk: string) {
    if (envelope) {
      envelope.push(chunk)
      return ''
    }
    const text = pending + chunk
    const marker = dsmlStart(text)
    if (marker >= 0) {
      envelope = [text.slice(marker)]
    }
    const end = marker >= 0 ? marker : text.length - dsmlPrefixLength(text)
    pending = marker >= 0 ? '' : text.slice(end)
    const visible = text.slice(0, end)
    hasProse ||= visible.trim().length > 0
    return visible
  }

  for await (const event of events) {
    if (event.type === 'content_block_start') {
      maxIndex = Math.max(maxIndex, event.index)
      const block = event.content_block
      if (block.type === 'text') {
        yield { ...event, content_block: { ...block, text: visibleText(block.text) } }
        continue
      }
      nativeCall ||= block.type === 'tool_use'
    } else if (event.type === 'content_block_delta') {
      if (event.delta.type === 'text_delta') {
        const text = visibleText(event.delta.text)
        if (text) {
          yield { ...event, delta: { type: 'text_delta', text } }
        }
        continue
      }
      if (envelope && event.delta.type === 'citations_delta') {
        continue
      }
    } else if (event.type === 'message_delta') {
      const reason = event.delta.stop_reason
      if (envelope || pending.includes('｜')) {
        if (!nativeCall && reason !== 'refusal') {
          const calls = envelope && !hasProse && (reason === 'end_turn' || reason === 'tool_use')
            ? parseDsmlCalls(envelope.join(''), new Set(tools.map(tool => tool.name)))
            : undefined
          if (!calls) {
            throw new UploadedToolFormatError()
          }
          for (const { name, input } of calls) {
            const index = ++maxIndex
            const id = 'toolu_' + createId().replace(/-/g, '')
            yield { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input } }
            yield { type: 'content_block_stop', index }
          }
          yield { ...event, delta: { ...event.delta, stop_reason: 'tool_use' } }
          continue
        }
      } else if (pending) {
        // A literal trailing "<" or "</" is ordinary prose once the message ends.
        const index = ++maxIndex
        yield { type: 'content_block_start', index, content_block: { type: 'text', text: pending } }
        yield { type: 'content_block_stop', index }
      }
    }
    yield event
  }
}
