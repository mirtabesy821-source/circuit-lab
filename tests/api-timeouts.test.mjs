import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'

const sourceRoot = new URL('../src/', import.meta.url).href
globalThis.__API_ORIGIN__ = ''
const hooks = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(sourceRoot) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url === sourceRoot + 'services/api/client.ts') {
      const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' })
      return { format: 'module', shortCircuit: true, source }
    }
    return next(url, context)
  },
})
const { streamMessage, uploadFile, verifyApiKey } = await import('../src/services/api/client.ts')
const { transcribe } = await import('../src/services/api/speech.ts')
const { trialGateway } = await import('../src/services/api/hostedTrial.ts')
const { isProviderReady } = await import('../src/services/settings.ts')
const { describeUploadError } = await import('../src/services/attachments.ts')
const { isRetryableApiError } = await import('../src/services/api/errors.ts')
const { loadTeachingSkill } = await import('../src/features/experiment/teachingSkill.ts')
hooks.deregister()
delete globalThis.__API_ORIGIN__

const message = { model: 'test', messages: [] }

test('the hosted trial admits only keyless DeepSeek on the published origin for the Beijing calendar day', async t => {
  const site = { origin: 'https://5km5k6.gicp.fun' }
  globalThis.location = site
  t.after(() => { delete globalThis.location })
  const start = Date.parse('2026-12-02T16:00:00Z'), end = Date.parse('2026-12-03T16:00:00Z')
  let now = start - 1
  t.mock.method(Date, 'now', () => now)
  const guest = { provider: 'deepseek', apiKey: null }
  assert.equal(isProviderReady(guest), false)
  now = start
  assert.equal(isProviderReady(guest), true)
  assert.equal(isProviderReady({ ...guest, provider: 'custom', customProvider: null }), false)
  site.origin = 'https://another.example'
  assert.equal(isProviderReady(guest), false)
  site.origin = 'https://5km5k6.gicp.fun'
  now = end - 1
  const seen = []
  const fileId = 'file-trial-file-api-fixture.' + 'a'.repeat(43)
  const personal = 'test-personal-credential'
  const send = (key, id) => Array.fromAsync(streamMessage(key, { ...message,
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'file', file_id: id } }] }],
  }, new AbortController().signal))
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const headers = new Headers(init.headers)
    seen.push(url)
    if (url.startsWith(trialGateway + '/')) {
      assert.equal(headers.has('authorization') || headers.has('x-api-key'), false)
    } else {
      assert.ok(headers.get('x-api-key') === personal || headers.get('authorization') === 'Bearer ' + personal)
    }
    if (url.endsWith('/messages')) {
      assert.equal(headers.get('anthropic-beta'), 'files-api-2025-04-14')
      return new Response('event: message_stop\ndata: {"type":"message_stop"}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (url.endsWith('/asr')) return Response.json({ text: '电压表' })
    return Response.json({ id: fileId })
  })
  assert.equal((await uploadFile('', new File(['probe'], 'sample.txt'), 'user_data')).id, fileId)
  assert.equal((await send('', fileId)).at(-1).type, 'message_stop')
  assert.equal(await transcribe('', new Blob(['audio'])), '电压表')
  await verifyApiKey(personal)
  await send(personal, 'file-personal-fixture')
  await transcribe(personal, new Blob(['audio']))
  await assert.rejects(send(personal, fileId), e => e.status === 400)
  await assert.rejects(send('', 'file-personal-fixture'), e => e.status === 400)
  now = end
  assert.equal(isProviderReady(guest), false)
  assert.equal(isProviderReady({ ...guest, apiKey: personal }), true)
  await assert.rejects(send('', fileId), e => e.status === 401)
  assert.deepEqual(seen, [trialGateway + '/anthropic/v1/files', trialGateway + '/anthropic/v1/messages',
    trialGateway + '/v1/tools/asr', '/models', '/anthropic/v1/messages', '/v1/tools/asr'])
})
const pendingFetch = (_url, { signal }) =>
  new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  )

for (const [name, start, duration, check] of [
  [
    'file upload',
    (signal) => uploadFile('', new File(['sample'], 'sample.txt'), 'user_data', signal),
    180_000,
    (err) => isRetryableApiError(err) && describeUploadError(err).key === 'uploadTimedOut',
  ],
  [
    'teaching rules',
    (signal) => loadTeachingSkill(signal),
    20_000,
    (err) => /超时.*重试/.test(err.message),
  ],
  [
    'model response headers',
    (signal) => streamMessage('', message, signal).next(),
    90_000,
    (err) => err.localMessage?.key === 'replyTimedOut',
  ],
]) {
  test(name + ' times out while waiting for headers', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const fetch = t.mock.method(globalThis, 'fetch', pendingFetch)
    const parent = new AbortController()
    const result = start(parent.signal)
    await setImmediate()
    const [, { signal }] = fetch.mock.calls[0].arguments
    t.mock.timers.tick(duration - 1)
    assert.equal(signal.aborted, false)
    t.mock.timers.tick(1)
    assert.equal(signal.aborted, true)
    assert.equal(parent.signal.aborted, false)
    await assert.rejects(result, check)
  })
}

test('model progress extends the deadline while heartbeats, empty deltas and partial frames do not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let source
  let cancelled
  const body = new ReadableStream({
    start(controller) {
      source = controller
    },
    cancel(reason) {
      cancelled = reason
    },
  })
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(body, {
        headers: { 'Content-Type': 'text/event-stream' },
      })
  )
  const result = Array.fromAsync(streamMessage('', message, new AbortController().signal))
  const send = (text) => source.enqueue(new TextEncoder().encode(text))
  await setImmediate()
  t.mock.timers.tick(89_000)
  send(
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"分析"}}\n\n'
  )
  await setImmediate()
  t.mock.timers.tick(89_000)
  send(': keep-alive\n\ndata: {"type":"ping"}\n\n')
  send('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":""}}\n\n')
  send('data: {"type":')
  await setImmediate()
  assert.equal(cancelled, undefined)
  t.mock.timers.tick(1_000)
  assert.equal(cancelled?.localMessage?.key, 'replyTimedOut')
  await assert.rejects(result, (error) => error === cancelled)
  assert.equal(body.locked, false)
})

test('manual cancellation reaches the fetch unchanged and completed requests dispose their deadlines', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fetch = t.mock.method(globalThis, 'fetch', pendingFetch)
  const parent = new AbortController()
  const pending = streamMessage('', message, parent.signal).next()
  const reason = new DOMException('stopped', 'AbortError')
  parent.abort(reason)
  await assert.rejects(pending, (error) => error === reason)
  fetch.mock.mockImplementation(
    async () =>
      new Response('data: {"type":"message_stop"}\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      })
  )
  const nextParent = new AbortController()
  const events = await Array.fromAsync(streamMessage('', message, nextParent.signal))
  assert.deepEqual(
    events.map((event) => event.type),
    ['message_stop']
  )
  const [, { signal }] = fetch.mock.calls[1].arguments
  t.mock.timers.tick(180_000)
  nextParent.abort()
  assert.equal(signal.aborted, false)
})

test('a stalled file or rules response body times out after successful headers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream()))
  for (const [start, ms, matches] of [
    [
      () => uploadFile('', new File(['sample'], 'sample.txt'), 'user_data'),
      180_000,
      (error) => describeUploadError(error).key === 'uploadTimedOut',
    ],
    [
      () => loadTeachingSkill(new AbortController().signal),
      20_000,
      (error) => /超时.*重试/.test(error.message),
    ],
  ]) {
    const result = start()
    await setImmediate()
    t.mock.timers.tick(ms)
    await assert.rejects(result, matches)
    assert.equal(fetch.mock.calls.at(-1).arguments[1].signal.aborted, true)
  }
})
