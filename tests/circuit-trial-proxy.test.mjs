import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import proxy from '../cloudfunctions/circuit-trial/server.cjs'

const { createTrialServer, EXPIRES_AT } = proxy
const origin = 'https://5km5k6.gicp.fun'
const messages = '/anthropic/v1/messages', files = '/anthropic/v1/files', speech = '/v1/tools/asr'
const sample = { model: 'deepseek-flash', messages: [{ role: 'user', content: '画电路' }] }
const json = (body) => ({ method: 'POST', headers: { origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const sse = data => new Response(data, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })

async function serve(t, options) {
  const server = createTrialServer({ readTrialKey: async () => 'local-test-credential',
    now: () => EXPIRES_AT - 60_000, ...options })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/circuit-trial'
  return (path, options) => fetch(base + path, options)
}

test('only the production origin and supported POST endpoints can spend a trial credential', async t => {
  let keys = 0, forwarded = 0
  const call = await serve(t, { readTrialKey: async () => { keys++; return 'test' },
    upstream: async () => { forwarded++; return sse('test') } })
  const preflight = await call(messages, { method: 'OPTIONS', headers: { origin } })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  assert.match(preflight.headers.get('access-control-allow-headers'), /Anthropic-Beta/i)
  for (const [path, request, status] of [
    [messages, { ...json(sample), headers: { origin: 'https://other.example' } }, 403],
    [messages, { method: 'POST' }, 403], [files + '/file-api-private', { headers: { origin } }, 404],
    [messages, { headers: { origin } }, 405], ['/models', json({}), 404], [messages + '?to=elsewhere', json(sample), 404],
    [files, json({}), 415],
  ]) assert.equal((await call(path, request)).status, status)
  assert.equal(keys, 0)
  assert.equal((await call(messages, json({ ...sample, model: 'unsupported' }))).status, 400)
  assert.equal((await call(messages, json({ ...sample, max_tokens: 32769 }))).status, 400)
  assert.equal(forwarded, 0)
})

test('a signed trial upload can be referenced from messages while raw, altered and other-key IDs cannot', async t => {
  let key = 'local-test-key-one'
  const seen = []
  const call = await serve(t, { readTrialKey: async () => key, upstream: async (url, init) => {
    seen.push({ url, init })
    if (url.endsWith(files)) return Response.json({ id: 'file-api-sample', type: 'file', filename: '题.png', size_bytes: 4 })
    return sse('event: message_stop\n\n')
  } })
  const form = new FormData()
  form.append('file', new Blob(['abcd'], { type: 'image/png' }), '题.png')
  const uploaded = await call(files, { method: 'POST', headers: { origin }, body: form })
  const file = await uploaded.json()
  assert.equal(uploaded.status, 200)
  assert.match(file.id, /^file-trial-/)
  assert.equal(file.filename, '题.png')
  assert.equal(seen[0].url, 'https://api.deepseek.com' + files)
  assert.equal(seen[0].init.headers['anthropic-beta'], 'files-api-2025-04-14')
  assert.match(seen[0].init.body.toString(), /Content-Type: image\/png/i)
  const image = (id) => ({ type: 'image', source: { type: 'file', file_id: id } })
  const request = (id) => json({ ...sample, messages: [
    { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'geometry', input: { file_id: 'user-data' } }] },
    { role: 'user', content: [image(id), { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'eA==' } },
      { type: 'text', text: 'literal file-api-private' }] },
  ] })
  const result = await call(messages, request(file.id))
  assert.equal(result.status, 200)
  await result.text()
  const { init } = seen[1], body = JSON.parse(init.body)
  assert.equal(body.messages[1].content[0].source.file_id, 'file-api-sample')
  assert.equal(body.messages[0].content[0].input.file_id, 'user-data')
  assert.equal(body.messages[1].content[2].text, 'literal file-api-private')
  assert.equal(body.stream, true)
  assert.equal(init.headers['anthropic-beta'], 'files-api-2025-04-14')
  assert.equal(init.headers['x-api-key'], key)
  assert.equal(init.redirect, 'error')
  for (const bad of ['file-api-private', file.id + 'x', file.id.replace('sample', 'other')]) {
    assert.equal((await call(messages, request(bad))).status, 400)
  }
  key = 'local-test-key-two'
  assert.equal((await call(messages, request(file.id))).status, 400)
  assert.equal(seen.length, 2)
})

test('SSE arrives before completion and in-flight generation stops at the fixed server deadline', async t => {
  const start = Date.now()
  let signal
  const call = await serve(t, { now: () => EXPIRES_AT - 500 + Date.now() - start,
    upstream: async (_url, init) => {
      signal = init.signal
      return sse(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(': first chunk\n\n')) } }))
    } })
  const res = await call(messages, json(sample))
  const reader = res.body.getReader()
  assert.equal(res.status, 200)
  assert.match(new TextDecoder().decode((await reader.read()).value), /first chunk/)
  assert.ok(!signal.aborted)
  await assert.rejects(reader.read())
  assert.ok(signal.aborted)
  assert.equal((await call(messages, json(sample))).status, 410)
})

test('expired keys are never read, missing keys stay private and Chinese speech responses retain their text', async t => {
  let reads = 0, sent = 0
  const expired = await serve(t, { now: () => EXPIRES_AT, readTrialKey: async () => { reads++; return 'never' } })
  assert.equal((await expired(messages, json(sample))).status, 410)
  assert.equal(reads, 0)
  const unavailable = await serve(t, { readTrialKey: async () => null, upstream: async () => { sent++ } })
  assert.equal((await unavailable(messages, json(sample))).status, 503)
  assert.equal(sent, 0)
  const call = await serve(t, { upstream: async (url, init) => {
    assert.equal(url, 'https://api.deepseek.com' + speech)
    assert.equal(init.headers.Authorization, 'Bearer local-test-credential')
    assert.ok(!('x-cloudbase-context' in init.headers))
    return Response.json({ text: '电流表读数' })
  } })
  const form = new FormData()
  form.append('file', new Blob(['audio'], { type: 'audio/wav' }), 'recording.wav')
  const res = await call(speech, { method: 'POST', headers: { origin, 'x-cloudbase-context': 'private' }, body: form })
  assert.deepEqual(await res.json(), { text: '电流表读数' })
})

test('oversized audio and upstream diagnostics never reach the client as successful responses', async t => {
  let sent = 0
  const call = await serve(t, { upstream: async () => {
    sent++
    return Response.json({ error: { message: 'upstream private diagnostic' } }, { status: 400 })
  } })
  const audio = new FormData()
  audio.append('file', new Blob([new Uint8Array(8 * 1024 * 1024 + 65536)]), 'oversized.wav')
  assert.equal((await call(speech, { method: 'POST', headers: { origin }, body: audio })).status, 413)
  assert.equal(sent, 0)
  const res = await call(messages, json(sample))
  assert.equal(res.status, 400)
  assert.doesNotMatch(await res.text(), /upstream private diagnostic/)
  assert.equal(sent, 1)
})
