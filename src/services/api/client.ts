import { translate, type TranslationMessage } from '../../i18n/index.js'
import { requestDeadline, throwIfAborted, withRequestTimeout } from '../../utils/abort.js'
import { resizeUploadImage } from '../../utils/resizeUploadImage.js'
import { readMessageEvent } from './parseEvent.js'
import { isTrialFile, isTrialSite, trialGateway, usesHostedTrial } from './hostedTrial.js'
import { readServerSentEvents } from './sse.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
  FileObject,
  FilePurpose,
  MessageStreamEvent,
} from './types.js'

/** 构建期 API 地址，默认 https://api.deepseek.com；本地开发支持开发服务器代理 */
export const API_ORIGIN = __API_ORIGIN__
/** Anthropic 兼容接口的前缀 */
const ANTHROPIC_BASE_URL = `${API_ORIGIN}/anthropic/v1`
/** 引用 Files API 上传的图片、调用 Anthropic 兼容 Files API 时必须携带 */
const FILES_BETA = 'files-api-2025-04-14'
const UPLOAD_TIMEOUT_MS = 180_000
const MESSAGE_IDLE_TIMEOUT_MS = 90_000

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束或长时间无响应 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number,
    readonly providerType?: string
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

export const request = async (url: string, init: RequestInit): Promise<Response> => {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

const anthropicHeaders = (apiKey: string, beta: boolean): Record<string, string> => ({
  // DeepSeek 兼容接口的鉴权方式，也可使用 Authorization: Bearer。
  ...(apiKey ? { 'x-api-key': apiKey } : {}),
  // Files API 和通过 file_id 引用图片时必传；纯文本聊天无需携带。
  ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
})

/** Resolve on each request so an open tab observes the end of the trial. */
export function deepSeekAccess(apiKey: string) {
  const trial = usesHostedTrial(apiKey)
  if (!apiKey && !trial && isTrialSite()) {
    throw new ApiError('http', { key: 'apiKeyStart' }, 401)
  }
  return { origin: trial ? trialGateway : API_ORIGIN, trial }
}

/** 用 GET /models 校验 API Key（不产生费用） */
export const verifyApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  await request(`${API_ORIGIN}/models`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
}

/**
 * POST /anthropic/v1/files 上传附件（不设过期时间，会话里的历史附件一直可用）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> =>
  withRequestTimeout(
    signal,
    UPLOAD_TIMEOUT_MS,
    () => new ApiError('network', { key: 'uploadTimedOut' }),
    async (uploadSignal) => {
      const form = new FormData()
      if (purpose) {
        form.append('purpose', purpose)
      }
      form.append('file', purpose === null ? await resizeUploadImage(file, uploadSignal) : file)
      const { origin, trial } = deepSeekAccess(apiKey)
      const response = await request(`${origin}/anthropic/v1/files`, {
        method: 'POST',
        headers: anthropicHeaders(apiKey, true),
        body: form,
        signal: uploadSignal,
      })
      const result: FileObject = await response.json()
      if (!result || typeof result.id !== 'string' || !result.id || trial !== isTrialFile(result.id)) {
        throw new ApiError('protocol', { key: 'uploadFileStatusFailed' })
      }
      return result
    }
  )

/** DELETE /anthropic/v1/files/{file_id} */
export const deleteFile = async (apiKey: string, fileId: string): Promise<void> => {
  await request(`${ANTHROPIC_BASE_URL}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: anthropicHeaders(apiKey, true),
  })
}

/**
 * POST /anthropic/v1/messages（stream: true），逐个产出流式事件，收到 message_stop 时结束。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const deadline = requestDeadline(
    signal,
    MESSAGE_IDLE_TIMEOUT_MS,
    () => new ApiError('interrupted', { key: 'replyTimedOut' })
  )
  try {
    for await (const event of receiveMessage(apiKey, body, deadline.signal)) {
      throwIfAborted(deadline.signal)
      if (hasReplyProgress(event)) {
        deadline.reset()
      }
      yield event
    }
  } catch (error) {
    throwIfAborted(deadline.signal)
    // A fetch body can reject with TypeError after headers and earlier SSE frames have arrived.
    if (error instanceof TypeError) {
      throw new ApiError('network', error.message)
    }
    throw error
  } finally {
    deadline.dispose()
  }
}

function hasReplyProgress(event: MessageStreamEvent): boolean {
  if (event.type !== 'content_block_delta') {
    return true
  }
  const { delta } = event
  switch (delta.type) {
    case 'text_delta':
      return !!delta.text
    case 'thinking_delta':
      return !!delta.thinking
    case 'input_json_delta':
      return !!delta.partial_json
    case 'signature_delta':
      return !!delta.signature
    case 'citations_delta':
      return true
  }
}

async function* receiveMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const { origin, trial } = deepSeekAccess(apiKey)
  let hasFile = false
  for (const { content } of body.messages) {
    if (typeof content === 'string') {
      continue
    }
    for (const block of content) {
      if (block.type === 'image' || block.type === 'document') {
        hasFile = true
        if (block.source.type === 'file' && isTrialFile(block.source.file_id) !== trial) {
          throw new ApiError('http', 'image.source.file_id: invalid file_id', 400)
        }
      }
    }
  }
  const response = await request(`${origin}/anthropic/v1/messages`, {
    method: 'POST',
    headers: {
      ...anthropicHeaders(apiKey, hasFile),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName !== 'error') {
        continue
      }
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message, undefined, payload.error.type)
    }
    if (eventName === 'error') {
      throw new ApiError('stream', data)
    }
    const event = readMessageEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  // 服务端没有提供错误内容时保持为空，不推测断流原因。
  throw new ApiError('interrupted', '')
}
