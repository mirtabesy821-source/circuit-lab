import { requestDeadline, throwIfAborted, withRequestTimeout } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import { resizeUploadImage } from '../../utils/resizeUploadImage.js'
import type { CustomProvider } from '../settings.js'
import { ApiError, request } from './client.js'
import { customChatUrl } from './customEndpoint.js'
import { readServerSentEvents } from './sse.js'
import type {
  CreateMessageRequest,
  FileBlockParam,
  MessageStreamEvent,
  MessageUsage,
  StopReason,
} from './types.js'

type ResolveFile = (id: string, type: FileBlockParam['type'], signal: AbortSignal) => Promise<File>
type UserPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'file'; file: { filename: string; file_data: string } }
type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | UserPart[] }
  | {
      role: 'assistant'
      content: string | null
      reasoning_content?: string
      tool_calls?: ToolCall[]
    }
  | { role: 'tool'; tool_call_id: string; content: string }

const dataUrl = (file: Blob, signal: AbortSignal): Promise<string> =>
  new Promise((resolve, reject) => {
    throwIfAborted(signal)
    const reader = new FileReader()
    const abort = () => reader.abort()
    signal.addEventListener('abort', abort, { once: true })
    reader.onloadend = () => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) {
        reject(signal.reason)
      } else if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(reader.error ?? new Error('无法读取附件'))
      }
    }
    reader.readAsDataURL(file)
  })

async function attachmentPart(
  block: FileBlockParam,
  resolveFile: ResolveFile | undefined,
  signal: AbortSignal
): Promise<UserPart> {
  if (!resolveFile) {
    throw new ApiError('protocol', '自定义模型需要附件的本地原件，请重新添加文件。')
  }
  const file = await resolveFile(block.source.file_id, block.type, signal)
  throwIfAborted(signal)
  if (block.type === 'image') {
    const image = await resizeUploadImage(file, signal)
    return { type: 'image_url', image_url: { url: await dataUrl(image, signal) } }
  }
  return { type: 'file', file: { filename: file.name, file_data: await dataUrl(file, signal) } }
}

async function chatMessages(
  body: CreateMessageRequest,
  signal: AbortSignal,
  resolveFile?: ResolveFile
) {
  const result: ChatMessage[] = [{ role: 'system', content: body.system }]
  const files = new Map<string, UserPart>()
  for (const message of body.messages) {
    if (message.role === 'latest_reminder') {
      continue
    } else if (typeof message.content === 'string') {
      result.push({ role: 'user', content: message.content })
    } else if (message.role === 'assistant') {
      const calls: ToolCall[] = []
      let content = '',
        thinking = ''
      for (const block of message.content) {
        if (block.type === 'text') {
          content += block.text
        }
        if (block.type === 'thinking') {
          thinking += block.thinking
        }
        if (block.type === 'tool_use') {
          calls.push({
            id: block.id,
            type: 'function',
            function: { name: block.name, arguments: JSON.stringify(block.input) },
          })
        }
      }
      if (content || thinking || calls.length) {
        result.push({
          role: 'assistant',
          content: content || null,
          ...(thinking && { reasoning_content: thinking }),
          ...(calls.length > 0 && { tool_calls: calls }),
        })
      }
    } else {
      const parts: UserPart[] = []
      for (const block of message.content) {
        if (block.type === 'tool_result') {
          result.push({ role: 'tool', tool_call_id: block.tool_use_id, content: block.content })
        } else if (block.type === 'text') {
          parts.push(block)
        } else {
          if (block.source.type === 'base64') {
            parts.push({ type: 'image_url', image_url: { url: 'data:' + block.source.media_type + ';base64,' + block.source.data } })
            continue
          }
          const key = block.type + ':' + block.source.file_id
          const part = files.get(key) ?? (await attachmentPart({ type: block.type, source: block.source }, resolveFile, signal))
          files.set(key, part)
          parts.push(part)
        }
      }
      if (parts.length) {
        result.push({ role: 'user', content: parts })
      }
    }
  }
  // Chat Completions has no portable assistant prefill. Make continuation an explicit user turn.
  if (result.at(-1)?.role === 'assistant') {
    result.push({ role: 'user', content: '请从上一条回答结束处继续，只输出后续内容。' })
  }
  return result
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const protocolError = () =>
  new ApiError('protocol', '自定义服务返回了无效的 Chat Completions 响应。')
const tokenCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0
function messageUsage(value: unknown): MessageUsage | undefined {
  if (!object(value) || !tokenCount(value.prompt_tokens) || !tokenCount(value.completion_tokens)) {
    return undefined
  }
  const details = value.prompt_tokens_details
  const cached =
    object(details) && tokenCount(details.cached_tokens)
      ? Math.min(value.prompt_tokens, details.cached_tokens)
      : 0
  return {
    input_tokens: value.prompt_tokens - cached,
    output_tokens: value.completion_tokens,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
  }
}

async function* responseFrames(response: Response, signal: AbortSignal): AsyncGenerator<unknown> {
  const type = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (type.includes('application/json')) {
    yield await response.json()
    return
  }
  if (!response.body || !type.includes('text/event-stream')) {
    throw protocolError()
  }
  for await (const { data, event } of readServerSentEvents(response.body, signal)) {
    if (data.trim() === '[DONE]') {
      return
    }
    let frame: unknown
    try {
      frame = JSON.parse(data)
    } catch {
      throw event === 'error' ? new ApiError('stream', data) : protocolError()
    }
    if (event === 'error') {
      const message = object(frame) && object(frame.error) ? frame.error.message : undefined
      throw new ApiError('stream', typeof message === 'string' ? message : data)
    }
    yield frame
  }
}

type PendingCall = { id: string; name: string; arguments: string[] }
function collectCalls(pending: Map<number, PendingCall>, pieces: unknown, wholeMessage: boolean) {
  if (!Array.isArray(pieces)) {
    throw protocolError()
  }
  let progress = false
  for (const [position, piece] of pieces.entries()) {
    if (!object(piece) || (piece.type !== undefined && piece.type !== 'function')) {
      throw protocolError()
    }
    const index = piece.index ?? (wholeMessage ? position : undefined)
    if (!tokenCount(index)) {
      throw protocolError()
    }
    const call = pending.get(index) ?? { id: '', name: '', arguments: [] }
    pending.set(index, call)
    if (piece.id != null && typeof piece.id !== 'string') {
      throw protocolError()
    }
    if (typeof piece.id === 'string' && piece.id) {
      call.id += piece.id
      progress = true
    }
    if (piece.function == null) {
      continue
    }
    if (!object(piece.function)) {
      throw protocolError()
    }
    const { name, arguments: args } = piece.function
    if ((name != null && typeof name !== 'string') || (args != null && typeof args !== 'string')) {
      throw protocolError()
    }
    if (typeof name === 'string' && name) {
      call.name += name
      progress = true
    }
    if (typeof args === 'string' && args) {
      call.arguments.push(args)
      progress = true
    }
  }
  return progress
}

function stopReason(value: unknown): StopReason {
  switch (value) {
    case 'stop':
      return 'end_turn'
    case 'length':
      return 'max_tokens'
    case 'tool_calls':
      return 'tool_use'
    case 'content_filter':
      return 'refusal'
    default:
      throw protocolError()
  }
}

export async function* streamCustomMessage(
  provider: CustomProvider,
  body: CreateMessageRequest,
  signal: AbortSignal,
  resolveFile?: ResolveFile
): AsyncGenerator<MessageStreamEvent> {
  const url = customChatUrl(provider.baseUrl)
  const messages = await withRequestTimeout(
    signal,
    180_000,
    () => new ApiError('network', { key: 'uploadTimedOut' }),
    (s) => chatMessages(body, s, resolveFile)
  )
  const tools = body.tools.flatMap((tool) =>
    'input_schema' in tool
      ? [
          {
            type: 'function' as const,
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.input_schema,
            },
          },
        ]
      : []
  )
  const deadline = requestDeadline(
    signal,
    90_000,
    () => new ApiError('interrupted', { key: 'replyTimedOut' })
  )
  try {
    const response = await request(url, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      signal: deadline.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
        ...(provider.apiKey && { Authorization: 'Bearer ' + provider.apiKey }),
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        stream: true,
        ...(tools.length > 0 && { tools }),
      }),
    })
    let started = false,
      refused = false,
      nextIndex = 0
    let open: { type: 'text' | 'thinking'; index: number } | undefined
    let reason: StopReason | undefined
    let usage: MessageUsage | undefined
    const calls = new Map<number, PendingCall>()
    for await (const frame of responseFrames(response, deadline.signal)) {
      throwIfAborted(deadline.signal)
      if (!object(frame)) {
        throw protocolError()
      }
      if (object(frame.error) && typeof frame.error.message === 'string') {
        throw new ApiError('stream', frame.error.message)
      }
      if (!Array.isArray(frame.choices)) {
        throw protocolError()
      }
      usage = messageUsage(frame.usage) ?? usage
      const choice = frame.choices.find((c) => object(c) && (c.index ?? 0) === 0)
      if (!choice) {
        continue
      }
      if (reason) {
        throw protocolError()
      }
      const delta = choice.delta ?? choice.message
      if (!object(delta)) {
        throw protocolError()
      }
      if (!started) {
        started = true
        deadline.reset()
        yield {
          type: 'message_start',
          message: {
            id: typeof frame.id === 'string' ? frame.id : createId(),
            model: provider.model,
          },
        }
      }
      for (const [kind, text] of [
        ['thinking', delta.reasoning_content ?? delta.reasoning],
        ['text', delta.content],
      ] as const) {
        if (text == null || text === '') {
          continue
        }
        if (typeof text !== 'string') {
          throw protocolError()
        }
        deadline.reset()
        if (open?.type !== kind) {
          if (open) {
            yield { type: 'content_block_stop', index: open.index }
          }
          open = { type: kind, index: nextIndex++ }
          yield {
            type: 'content_block_start',
            index: open.index,
            content_block:
              kind === 'text'
                ? { type: 'text', text: '' }
                : { type: 'thinking', thinking: '', signature: '' },
          }
        }
        yield {
          type: 'content_block_delta',
          index: open.index,
          delta:
            kind === 'text'
              ? { type: 'text_delta', text }
              : { type: 'thinking_delta', thinking: text },
        }
      }
      if (typeof delta.refusal === 'string' && delta.refusal) {
        refused = true
        deadline.reset()
      }
      if (delta.tool_calls != null && collectCalls(calls, delta.tool_calls, !!choice.message)) {
        deadline.reset()
      }
      if (choice.finish_reason != null) {
        reason = stopReason(choice.finish_reason)
      }
    }
    throwIfAborted(deadline.signal)
    if (!started || !reason) {
      throw new ApiError('interrupted', '')
    }
    if (open) {
      yield { type: 'content_block_stop', index: open.index }
    }
    if (refused) {
      reason = 'refusal'
    }
    if (reason === 'tool_use') {
      if (!calls.size) {
        throw protocolError()
      }
      const seen = new Set<string>()
      for (const [, call] of [...calls].sort(([a], [b]) => a - b)) {
        if (!call.id || seen.has(call.id) || !tools.some((t) => t.function.name === call.name)) {
          throw protocolError()
        }
        seen.add(call.id)
        const index = nextIndex++
        yield {
          type: 'content_block_start',
          index,
          content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} },
        }
        if (call.arguments.length) {
          yield {
            type: 'content_block_delta',
            index,
            delta: { type: 'input_json_delta', partial_json: call.arguments.join('') },
          }
        }
        yield { type: 'content_block_stop', index }
      }
    }
    yield { type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage }
    yield { type: 'message_stop' }
  } catch (error) {
    throwIfAborted(deadline.signal)
    throw error
  } finally {
    deadline.dispose()
  }
}
