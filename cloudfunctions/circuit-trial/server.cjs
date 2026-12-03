'use strict'

const { createServer } = require('node:http')
const { createHmac, timingSafeEqual } = require('node:crypto')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const ORIGIN = 'https://5km5k6.gicp.fun'
const EXPIRES_AT = Date.parse('2026-12-03T16:00:00Z')
const BETA = 'files-api-2025-04-14'
const MESSAGES = '/anthropic/v1/messages'
const FILES = '/anthropic/v1/files'
const ASR = '/v1/tools/asr'
const MiB = 1024 * 1024
const limits = new Map([[MESSAGES, 16 * MiB], [FILES, 64 * MiB + 65536], [ASR, 8 * MiB + 65536]])
const invalidFile = 'messages.content.source.file_id: invalid file_id'

class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function errorResponse(res, status, message) {
  if (res.destroyed || res.writableEnded) return
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ type: 'error', error: { message } }))
}

function fileSignature(key, id) {
  const signingKey = createHmac('sha256', key).update('circuit-trial/files/v1').digest()
  return createHmac('sha256', signingKey).update(id).digest('base64url')
}

function unpackFile(token, key) {
  const match = typeof token === 'string' && /^file-trial-(file-[\w-]{1,200})\.([\w-]{43})$/.exec(token)
  if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(fileSignature(key, match[1])))) {
    throw new RequestError(400, invalidFile)
  }
  return match[1]
}

function messagePayload(buffer, key) {
  let body
  try {
    body = JSON.parse(buffer)
  } catch {
    throw new RequestError(400, '消息必须是 JSON。')
  }
  if (!body || !['deepseek-flash', 'deepseek-v4-pro'].includes(body.model) || !Array.isArray(body.messages) ||
      (body.system !== undefined && typeof body.system !== 'string')) {
    throw new RequestError(400, '试用模型或消息格式无效。')
  }
  const fields = ['model', 'system', 'messages', 'thinking', 'output_config', 'tools', 'safety_check', 'title', 'max_tokens', 'stream']
  if (Object.keys(body).some(k => !fields.includes(k)) ||
      (body.tools !== undefined && (!Array.isArray(body.tools) || body.tools.some(t => !t ||
        (t.type !== undefined && !['deepseek_web_search', 'deepseek_read_url'].includes(t.type)))))) {
    throw new RequestError(400, '试用服务不支持该消息参数。')
  }
  const maximum = body.max_tokens ?? 32768
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 32768) {
    throw new RequestError(400, 'max_tokens 应在 1 至 32768 之间。')
  }
  // Only protocol objects refer to account files. Tool inputs and JSON quoted in text are user data.
  let hasFile = false
  const stack = [...body.messages]
  while (stack.length) {
    const value = stack.pop()
    if (!value || typeof value !== 'object') continue
    if (Object.hasOwn(value, 'file_id')) {
      value.file_id = unpackFile(value.file_id, key)
      hasFile = true
    }
    for (const [field, child] of Object.entries(value)) {
      if (field === 'input' && (value.type === 'tool_use' || value.type === 'server_tool_use')) continue
      if (child && typeof child === 'object') stack.push(child)
    }
  }
  return { body: JSON.stringify({ ...body, max_tokens: maximum, stream: true }), hasFile }
}

async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) throw new RequestError(413, '请求内容超过大小限制。')
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) throw new RequestError(413, '请求内容超过大小限制。')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

function createTrialServer({ readTrialKey, upstream = fetch, now = Date.now }) {
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Vary', 'Origin')
    if (req.headers.origin !== ORIGIN) return errorResponse(res, 403, '此站点无权调用试用服务。')
    res.setHeader('Access-Control-Allow-Origin', ORIGIN)
    const path = req.url?.replace(/^\/circuit-trial(?=\/)/, '')
    if (!limits.has(path)) return errorResponse(res, 404, '此接口不存在。')
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept, Anthropic-Beta, Anthropic-Version', 'Access-Control-Max-Age': '300' })
      return res.end()
    }
    if (req.method !== 'POST') return errorResponse(res, 405, '此接口接受 POST 请求。')
    const remaining = EXPIRES_AT - now()
    if (remaining <= 0) return errorResponse(res, 410, '试用已到期，请使用自己的 API Key。')
    const timeout = Math.min(remaining, 240_000)
    const controller = new AbortController()
    function checkDeadline() {
      if (now() >= EXPIRES_AT) throw new RequestError(410, '试用已到期。')
      controller.signal.throwIfAborted()
    }
    const deadline = setTimeout(() => {
      controller.abort()
      const expired = now() >= EXPIRES_AT
      if (!req.complete) res.once('finish', () => req.destroy())
      errorResponse(res, expired ? 410 : 504, expired ? '试用已到期。' : '服务响应超时。')
    }, timeout)
    res.once('close', () => controller.abort())
    try {
      const contentType = req.headers['content-type'] ?? ''
      const json = path === MESSAGES
      if (!(json ? /^application\/json(?:;|$)/i : /^multipart\/form-data\s*;[^\r\n]*\bboundary=/i).test(contentType)) {
        throw new RequestError(415, '请求内容类型不正确。')
      }
      const body = await readBody(req, limits.get(path))
      checkDeadline()
      const key = await readTrialKey()
      checkDeadline()
      if (!key) throw new RequestError(503, '试用暂不可用，请使用自己的 API Key。')
      const message = json ? messagePayload(body, key) : undefined
      const headers = path === ASR ? { Authorization: 'Bearer ' + key } : { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
      headers['Content-Type'] = contentType
      if (json) headers.Accept = 'text/event-stream'
      if (path === FILES || message?.hasFile || (json && req.headers['anthropic-beta'] === BETA)) headers['anthropic-beta'] = BETA
      checkDeadline()
      const response = await upstream('https://api.deepseek.com' + path, {
        method: 'POST', body: message?.body ?? body, headers, redirect: 'error', signal: controller.signal,
      })
      checkDeadline()
      if (!response.ok) {
        const detail = response.status === 400 ? (await response.text()).slice(0, 2048) : ''
        if (!response.bodyUsed) await response.body?.cancel()
        if (message?.hasFile && /file_ids do not exist|file data not found|invalid file_id/i.test(detail)) {
          throw new RequestError(400, invalidFile)
        }
        throw new RequestError(response.status, 'DeepSeek 请求失败（' + response.status + '）。')
      }
      if (path === FILES) {
        const file = await response.json()
        if (file?.type !== 'file' || typeof file.id !== 'string' || !/^file-[\w-]{1,200}$/.test(file.id)) {
          throw new Error('invalid file response')
        }
        const id = 'file-trial-' + file.id + '.' + fileSignature(key, file.id)
        checkDeadline()
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id, type: 'file', filename: file.filename, mime_type: file.mime_type,
          size_bytes: file.size_bytes, created_at: file.created_at }))
        return
      }
      const expected = json ? 'text/event-stream' : 'application/json'
      if (!response.body || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== expected) {
        await response.body?.cancel()
        throw new Error('unexpected response type')
      }
      res.writeHead(200, { 'Content-Type': expected + '; charset=utf-8', 'X-Accel-Buffering': 'no' })
      res.flushHeaders()
      await pipeline(Readable.fromWeb(response.body), async function* (source) {
        for await (const chunk of source) {
          checkDeadline()
          yield chunk
        }
      }, res, { signal: controller.signal })
    } catch (error) {
      const known = error instanceof RequestError
      errorResponse(res, known ? error.status : 502, known ? error.message : '试用服务暂时无法完成请求。')
    } finally {
      clearTimeout(deadline)
      controller.abort()
    }
  })
}

module.exports = { createTrialServer, EXPIRES_AT }

if (require.main === module) {
  const { readTrialKey } = require('./key.cjs')
  createTrialServer({ readTrialKey }).listen(9000, '0.0.0.0')
}
