import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import ttsProxy from '../cloudfunctions/xiaolu-tts/server.cjs'

const { createTtsServer, DEFAULT_MODEL, DEFAULT_VOICE, MAX_TEXT_LENGTH } = ttsProxy

const page = readFileSync(new URL('../循图问电-动态助手.html', import.meta.url), 'utf8')
const [, payload, engine] =
  /id="xiaolu-local-voice-data" type="application\/json">([^<]+)<\/script>\s*<script>([\s\S]*?)<\/script>/.exec(
    page
  )
const bank = JSON.parse(payload)

function createVoiceHarness(options = {}) {
  const clips = []
  const sources = []
  const decodedBuffers = []
  const store = new Map(Object.entries(options.storage || {}))
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  }
  class AudioContext {
    state = 'running'
    currentTime = 0
    createBuffer(_channels, length) {
      return { getChannelData: () => new Float32Array(length) }
    }
    createBufferSource() {
      const source = {
        connect() {},
        disconnect() {},
        stop() {
          this.stopped = true
        },
        start() {
          sources.push(this)
        },
      }
      return source
    }
    async decodeAudioData(buf) {
      decodedBuffers.push(buf)
      return { duration: 0.5, sampleRate: 24000, getChannelData: () => new Float32Array(12000) }
    }
  }
  class OfflineAudioContext {
    decodeAudioData() {
      return Promise.resolve({
        getChannelData: () => ({
          subarray(start) {
            clips.push(start)
            return []
          },
        }),
      })
    }
  }
  const window = { AudioContext, OfflineAudioContext, localStorage }
  vm.runInNewContext(engine, {
    window,
    localStorage,
    OfflineAudioContext,
    AbortController,
    fetch: options.fetch,
    setTimeout,
    clearTimeout,
    console: { warn() {} },
    atob,
    Uint8Array,
    document: { getElementById: () => ({ textContent: payload }) },
  })
  return { voice: window.xiaoluVoice, clips, sources, decodedBuffers, store }
}

test('direct SiliconFlow mode sends CosyVoice2 request, decodes audio, and aborts on cancel', async () => {
  const calls = []
  let resolveFetch
  const { voice, sources, decodedBuffers } = createVoiceHarness({
    storage: {
      'xiaolu:tts-api-key': 'test-sf-key',
      'xiaolu:tts-voice': DEFAULT_VOICE,
    },
    fetch: (url, init) => {
      calls.push({ url, init })
      return new Promise((resolve) => {
        resolveFetch = resolve
      })
    },
  })

  let ended = 0
  const errors = []
  voice.speak({ text: '现在画布是空白的。', onend: () => ended++, onerror: (e) => errors.push(e) })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.siliconflow.cn/v1/audio/speech')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-sf-key')
  const sentBody = JSON.parse(calls[0].init.body)
  assert.equal(sentBody.model, DEFAULT_MODEL)
  assert.equal(sentBody.voice, DEFAULT_VOICE)
  assert.equal(sentBody.input, '现在画布是空白的。')
  assert.equal(sentBody.response_format, 'mp3')

  const audioBytes = new Uint8Array([1, 2, 3, 4]).buffer
  resolveFetch(new Response(audioBytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }))
  await new Promise((resolve) => setTimeout(resolve, 15))

  assert.equal(decodedBuffers.length, 1)
  assert.equal(sources.length, 1)
  assert.equal(voice.lastSource, 'remote')
  sources[0].onended()
  assert.equal(ended, 1)
  assert.deepEqual(errors, [])

  // Verify cancel() aborts an in-flight remote synthesis request without calling onerror or local fallback.
  voice.speak({ text: '等待取消', onend: () => assert.fail('cancelled'), onerror: (e) => errors.push(e) })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.length, 2)
  assert.equal(calls[1].init.signal.aborted, false)
  voice.cancel()
  assert.equal(calls[1].init.signal.aborted, true)
  assert.deepEqual(errors, [])
})

test('proxy endpoint mode posts to proxy without Authorization header', async () => {
  const calls = []
  const { voice, sources } = createVoiceHarness({
    storage: {
      'xiaolu:tts-api-key': 'ignored-when-proxy-set',
      'xiaolu:tts-endpoint': 'https://example.tcloudbase.com/xiaolu-tts',
    },
    fetch: async (url, init) => {
      calls.push({ url, init })
      return new Response(new Uint8Array([9, 8, 7]).buffer, { status: 200 })
    },
  })

  let ended = 0
  voice.speak({ text: '请闭合开关。', onend: () => ended++ })
  await new Promise((resolve) => setTimeout(resolve, 15))

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://example.tcloudbase.com/xiaolu-tts')
  assert.equal('Authorization' in calls[0].init.headers, false)
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    text: '请闭合开关。',
    voice: DEFAULT_VOICE,
    model: DEFAULT_MODEL,
    speed: 1,
  })
  assert.equal(sources.length, 1)
  sources[0].onended()
  assert.equal(ended, 1)
})

test('remote TTS failure falls back cleanly to local offline voice bank', async () => {
  const { voice, clips, sources } = createVoiceHarness({
    storage: { 'xiaolu:tts-api-key': 'bad-key' },
    fetch: async () => new Response('unauthorized', { status: 401 }),
  })

  let ended = 0
  const errors = []
  voice.speak({ text: '电流', onend: () => ended++, onerror: (e) => errors.push(e) })
  await new Promise((resolve) => setTimeout(resolve, 15))

  assert.deepEqual(errors, [])
  assert.equal(voice.lastSource, 'local')
  assert.match(voice.lastError, /401/)
  assert.deepEqual(clips, ['dian4', 'liu2'].map((s) => bank.index[s][0]))
  assert.equal(sources.length, 1)
  sources[0].onended()
  assert.equal(ended, 1)
})

test('bu4 tone sandhi applies only to 不 and preserves 画布是 as bu4', async () => {
  const { voice, clips, sources } = createVoiceHarness()

  let ended = 0
  voice.speak({ text: '画布是不是', onend: () => ended++ })
  await new Promise((resolve) => setTimeout(resolve, 15))

  assert.deepEqual(
    clips,
    ['hua4', 'bu4', 'shi4', 'bu2', 'shi4'].map((s) => bank.index[s][0])
  )
  sources[0].onended()
  assert.equal(ended, 1)
})

async function serveTts(t, options = {}) {
  const server = createTtsServer({
    readApiKey: async () => 'proxy-secret-key',
    ...options,
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  const base = 'http://127.0.0.1:' + server.address().port
  return (path, init) => fetch(base + path, init)
}

test('CloudBase xiaolu-tts proxy enforces Origin, validates payloads, forwards MP3, and hides errors', async (t) => {
  const upstreamCalls = []
  const call = await serveTts(t, {
    upstream: async (url, init) => {
      upstreamCalls.push({ url, init })
      return new Response(new Uint8Array([0x49, 0x44, 0x33]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      })
    },
  })

  const allowedOrigin = 'https://5km5k6.gicp.fun'

  const preflight = await call('/xiaolu-tts', {
    method: 'OPTIONS',
    headers: { origin: allowedOrigin },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), allowedOrigin)

  // Origin rejection
  assert.equal(
    (
      await call('/xiaolu-tts', {
        method: 'POST',
        headers: { origin: 'https://evil.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你好' }),
      })
    ).status,
    403
  )

  // Text validation
  assert.equal(
    (
      await call('/xiaolu-tts', {
        method: 'POST',
        headers: { origin: allowedOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '   ' }),
      })
    ).status,
    400
  )
  assert.equal(
    (
      await call('/xiaolu-tts', {
        method: 'POST',
        headers: { origin: allowedOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '字'.repeat(MAX_TEXT_LENGTH + 1) }),
      })
    ).status,
    400
  )
  assert.equal(upstreamCalls.length, 0)

  // Valid request forwarding
  const ok = await call('/xiaolu-tts', {
    method: 'POST',
    headers: { origin: allowedOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '现在画布是空白的。', speed: 1.0 }),
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('content-type'), 'audio/mpeg')
  assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), new Uint8Array([0x49, 0x44, 0x33]))
  assert.equal(upstreamCalls.length, 1)
  assert.equal(upstreamCalls[0].url, 'https://api.siliconflow.cn/v1/audio/speech')
  assert.equal(upstreamCalls[0].init.headers.Authorization, 'Bearer proxy-secret-key')
  assert.deepEqual(JSON.parse(upstreamCalls[0].init.body), {
    model: DEFAULT_MODEL,
    voice: DEFAULT_VOICE,
    input: '现在画布是空白的。',
    response_format: 'mp3',
    speed: 1,
  })

  // Upstream error handling
  const failing = await serveTts(t, {
    upstream: async () => new Response('sensitive error', { status: 502 }),
  })
  const errRes = await failing('/xiaolu-tts', {
    method: 'POST',
    headers: { origin: allowedOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '测试' }),
  })
  assert.equal(errRes.status, 502)
  assert.doesNotMatch(await errRes.text(), /sensitive error/)
})
