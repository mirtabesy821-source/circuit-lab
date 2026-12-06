'use strict'

const { createServer } = require('node:http')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const DEFAULT_ALLOWED_ORIGINS = 'https://5km5k6.gicp.fun,http://localhost:8090,http://127.0.0.1:8090'
const DEFAULT_MODEL = 'FunAudioLLM/CosyVoice2-0.5B'
const DEFAULT_VOICE = 'speech:xiaolu-yuanqi:d909da5sssvc73dpjmsg:lvzxykbalxgdmyhzidsk'
const SILICONFLOW_SPEECH_URL = 'https://api.siliconflow.cn/v1/audio/speech'
const MAX_BODY_BYTES = 16 * 1024
const MAX_TEXT_LENGTH = 300
const REQUEST_TIMEOUT_MS = 30_000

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

async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) {
    throw new RequestError(413, '请求内容超过大小限制。')
  }
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) {
      throw new RequestError(413, '请求内容超过大小限制。')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

function parseTtsPayload(buffer, defaultVoice) {
  let body
  try {
    body = JSON.parse(buffer)
  } catch {
    throw new RequestError(400, '请求体必须是 JSON。')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new RequestError(400, '请求参数格式无效。')
  }
  const rawText = typeof body.text === 'string' ? body.text.trim() : ''
  if (!rawText) {
    throw new RequestError(400, '缺少朗读文本 text。')
  }
  if (rawText.length > MAX_TEXT_LENGTH) {
    throw new RequestError(400, `单次朗读文本不能超过 ${MAX_TEXT_LENGTH} 个字符。`)
  }
  const model = body.model === undefined ? DEFAULT_MODEL : body.model
  if (model !== DEFAULT_MODEL) {
    throw new RequestError(400, '不支持的语音模型。')
  }
  const speed = body.speed === undefined ? 1.0 : body.speed
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.5 || speed > 2.0) {
    throw new RequestError(400, 'speed 参数应在 0.5 至 2.0 之间。')
  }
  let voice = defaultVoice
  if (body.voice !== undefined && body.voice !== '') {
    if (typeof body.voice !== 'string' || !/^[a-zA-Z0-9._:/-]{1,160}$/.test(body.voice.trim())) {
      throw new RequestError(400, 'voice 参数格式无效。')
    }
    voice = body.voice.trim()
  }
  return { model, voice, input: rawText, response_format: 'mp3', speed }
}

function normalizePath(url) {
  const clean = (url || '/').split('?')[0]
  return clean.replace(/^\/xiaolu-tts(?=\/|$)/, '') || '/'
}

function createTtsServer({
  readApiKey = () => process.env.SILICONFLOW_API_KEY?.trim() || '',
  defaultVoice = process.env.SILICONFLOW_VOICE?.trim() || DEFAULT_VOICE,
  allowedOrigins = process.env.ALLOWED_ORIGINS ?? DEFAULT_ALLOWED_ORIGINS,
  upstream = fetch,
} = {}) {
  const origins = new Set(
    String(allowedOrigins)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  )

  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Vary', 'Origin')
    const origin = req.headers.origin
    if (!origins.has('*') && (!origin || !origins.has(origin))) {
      return errorResponse(res, 403, '此站点无权调用小路语音服务。')
    }
    res.setHeader('Access-Control-Allow-Origin', origins.has('*') ? origin || '*' : origin)

    const reqPath = normalizePath(req.url)
    if (reqPath !== '/' && reqPath !== '/v1/audio/speech') {
      return errorResponse(res, 404, '此接口不存在。')
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '300',
      })
      return res.end()
    }
    if (req.method !== 'POST') {
      return errorResponse(res, 405, '此接口仅接受 POST 请求。')
    }

    const controller = new AbortController()
    const deadline = setTimeout(() => {
      controller.abort()
      if (!req.complete) res.once('finish', () => req.destroy())
      errorResponse(res, 504, '语音合成超时。')
    }, REQUEST_TIMEOUT_MS)
    res.once('close', () => controller.abort())

    try {
      const contentType = req.headers['content-type'] ?? ''
      if (!/^application\/json(?:;|$)/i.test(contentType)) {
        throw new RequestError(415, '请求 Content-Type 必须为 application/json。')
      }
      const buffer = await readBody(req, MAX_BODY_BYTES)
      const payload = parseTtsPayload(buffer, defaultVoice)
      const apiKey = await readApiKey()
      if (!apiKey) {
        throw new RequestError(503, '语音服务未配置 SILICONFLOW_API_KEY。')
      }

      const response = await upstream(SILICONFLOW_SPEECH_URL, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: controller.signal,
      })

      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {})
        throw new RequestError(response.status, `上游语音合成失败（${response.status}）。`)
      }
      if (!response.body) {
        throw new Error('上游未返回音频流')
      }

      const mime = response.headers.get('content-type')?.split(';')[0].trim() || 'audio/mpeg'
      res.writeHead(200, {
        'Content-Type': mime,
        'X-Accel-Buffering': 'no',
      })
      res.flushHeaders()
      await pipeline(Readable.fromWeb(response.body), res, { signal: controller.signal })
    } catch (error) {
      const known = error instanceof RequestError
      errorResponse(
        res,
        known ? error.status : 502,
        known ? error.message : '语音服务暂时无法完成合成。'
      )
    } finally {
      clearTimeout(deadline)
      controller.abort()
    }
  })
}

module.exports = { createTtsServer, DEFAULT_MODEL, DEFAULT_VOICE, MAX_TEXT_LENGTH }

if (require.main === module) {
  createTtsServer().listen(9000, '0.0.0.0')
}
