import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'

const src = new URL('../src/', import.meta.url).href
globalThis.__API_ORIGIN__ = ''
const hooks = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(src) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url === src + 'services/api/client.ts') {
      const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' })
      return { format: 'module', shortCircuit: true, source }
    }
    return next(url, context)
  },
})
const { streamCustomMessage } = await import('../src/services/api/customProvider.ts')
hooks.deregister()
delete globalThis.__API_ORIGIN__

const provider = {
  baseUrl: 'https://provider.invalid/v1',
  apiKey: 'test-credential',
  model: 'custom-model',
}
const tool = {
  name: 'verify_circuit',
  description: 'Verify',
  input_schema: { type: 'object', properties: {} },
}
const body = {
  model: 'deepseek-flash',
  system: 'Physics',
  messages: [{ role: 'user', content: 'Help' }],
  thinking: { type: 'enabled' },
  tools: [tool, { type: 'deepseek_web_search' }],
  safety_check: { level: 'high' },
}
const choice = (delta, finish_reason = null) => ({
  id: 'r',
  choices: [{ index: 0, delta, finish_reason }],
})
const sse = (frames) =>
  new Response(
    frames.map((f) => 'data: ' + (typeof f === 'string' ? f : JSON.stringify(f)) + '\n\n').join(''),
    { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }
  )
const collect = (bodyArg = body, config = provider, resolver) =>
  Array.fromAsync(streamCustomMessage(config, bodyArg, new AbortController().signal, resolver))

test('send client tools and role-specific messages to the selected endpoint; stream text and reasoning', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    sse([
      choice({ role: 'assistant' }),
      choice({ reasoning_content: '推理' }),
      choice({ content: '结果' }),
      choice({}, 'stop'),
      { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
      '[DONE]',
    ])
  )
  const events = await collect({
    ...body,
    messages: [
      { role: 'latest_reminder', content: 'language, date' },
      ...body.messages,
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '细想', signature: 'private-sig' },
          { type: 'tool_use', id: 'call-1', name: tool.name, input: { id: 'S' } },
        ],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'call-1', content: '{"valid":true}' }],
      },
    ],
  })
  const [url, init] = request.mock.calls[0].arguments
  assert.equal(url, provider.baseUrl + '/chat/completions')
  assert.equal(init.headers.Authorization, 'Bearer test-credential')
  assert.equal(init.redirect, 'error')
  assert.equal(init.credentials, 'omit')
  const sent = JSON.parse(init.body)
  assert.equal(sent.model, 'custom-model')
  assert.equal(sent.tools.length, 1)
  assert.deepEqual(sent.tools[0].function.parameters, tool.input_schema)
  assert.equal(sent.messages[0].role, 'system')
  assert.deepEqual(sent.messages.map(m => m.role), ['system', 'user', 'assistant', 'tool'])
  assert.ok(!init.body.includes('private-sig'))
  assert.deepEqual(sent.messages.at(-1), {
    role: 'tool',
    tool_call_id: 'call-1',
    content: '{"valid":true}',
  })
  assert.equal(sent.messages.at(-2).reasoning_content, '细想')
  assert.equal(sent.messages.at(-2).tool_calls[0].function.arguments, '{"id":"S"}')
  assert.ok(events.some((e) => e.type === 'content_block_delta' && e.delta.thinking === '推理'))
  assert.ok(events.some((e) => e.type === 'content_block_delta' && e.delta.text === '结果'))
  assert.equal(events.at(-2).usage.output_tokens, 3)
  assert.equal(events.at(-1).type, 'message_stop')
})

test('assemble fragmented parallel tool calls by provider index and preserve their arguments', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    sse([
      choice({
        tool_calls: [
          {
            index: 0,
            id: 'a',
            type: 'function',
            function: { name: 'verify_', arguments: '{"x":' },
          },
          {
            index: 1,
            id: 'b',
            type: 'function',
            function: { name: 'verify_circuit', arguments: '{"y":2}' },
          },
        ],
      }),
      choice({ tool_calls: [{ index: 0, function: { name: 'circuit', arguments: '1}' } }] }),
      choice({}, 'tool_calls'),
      '[DONE]',
    ])
  )
  const events = await collect(body, { ...provider, apiKey: '' })
  assert.equal(request.mock.calls[0].arguments[1].headers.Authorization, undefined)
  const calls = events.filter((e) => e.content_block?.type === 'tool_use')
  assert.deepEqual(
    calls.map((e) => [e.content_block.id, e.content_block.name]),
    [
      ['a', tool.name],
      ['b', tool.name],
    ]
  )
  assert.deepEqual(
    calls.map((c) =>
      events
        .filter((e) => e.index === c.index && e.delta?.type === 'input_json_delta')
        .map((e) => e.delta.partial_json)
        .join('')
    ),
    ['{"x":1}', '{"y":2}']
  )
  assert.equal(events.at(-2).delta.stop_reason, 'tool_use')
})

test('map complete JSON responses, require a finish reason, and report provider errors', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      id: 'r',
      choices: [
        { index: 0, message: { role: 'assistant', content: '截断' }, finish_reason: 'length' },
      ],
    })
  )
  assert.equal((await collect()).at(-2).delta.stop_reason, 'max_tokens')
  request.mock.mockImplementation(async () => sse([choice({ content: '未完成' })]))
  await assert.rejects(collect(), (e) => e.kind === 'interrupted')
  request.mock.mockImplementation(async () => sse([{ error: { message: 'custom failure' } }]))
  await assert.rejects(collect(), /custom failure/)
})

test('manual stop cancels a pending custom response stream', async (t) => {
  let cancel
  const stream = new ReadableStream({
    cancel(reason) {
      cancel = reason
    },
  })
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  )
  const parent = new AbortController()
  const pending = Array.fromAsync(streamCustomMessage(provider, body, parent.signal))
  await setImmediate()
  const reason = new DOMException('manual stop', 'AbortError')
  parent.abort(reason)
  await assert.rejects(pending, (e) => e === reason)
  assert.equal(cancel, reason)
})

test('custom images and documents use the local originals, preserve filenames, and reuse duplicate references', async (t) => {
  const previousImage = globalThis.Image
  const previousReader = globalThis.FileReader
  t.after(() => {
    if (previousImage === undefined) delete globalThis.Image
    else globalThis.Image = previousImage
    if (previousReader === undefined) delete globalThis.FileReader
    else globalThis.FileReader = previousReader
  })
  globalThis.Image = class {
    naturalWidth = 10
    naturalHeight = 20
    async decode() {}
  }
  globalThis.FileReader = class {
    async readAsDataURL(blob) {
      this.result =
        'data:' + blob.type + ';base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onloadend()
    }
  }
  const request = t.mock.method(globalThis, 'fetch', async () =>
    sse([choice({ content: 'ok' }, 'stop'), '[DONE]'])
  )
  const image = { type: 'image', source: { type: 'file', file_id: 'local-image' } }
  const document = { type: 'document', source: { type: 'file', file_id: 'local-document' } }
  const withFiles = {
    ...body,
    messages: [
      { role: 'user', content: [image, { type: 'text', text: 'Compare' }, document, image] },
    ],
  }
  await assert.rejects(collect(withFiles), /本地原件/)
  assert.equal(request.mock.callCount(), 0)
  const resolved = []
  await collect(withFiles, provider, async (id, kind) => {
    resolved.push([id, kind])
    return kind === 'image'
      ? new File(['picture'], '接线.png', { type: 'image/png' })
      : new File(['document'], '实验.pdf', { type: 'application/pdf' })
  })
  assert.deepEqual(resolved, [
    ['local-image', 'image'],
    ['local-document', 'document'],
  ])
  const sent = JSON.parse(request.mock.calls[0].arguments[1].body)
  assert.deepEqual(sent.messages.at(-1).content, [
    { type: 'image_url', image_url: { url: 'data:image/png;base64,cGljdHVyZQ==' } },
    { type: 'text', text: 'Compare' },
    {
      type: 'file',
      file: { filename: '实验.pdf', file_data: 'data:application/pdf;base64,ZG9jdW1lbnQ=' },
    },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,cGljdHVyZQ==' } },
  ])
})

test('heartbeats cannot keep a stalled response alive and cancellation interrupts local file preparation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let source
  const response = new ReadableStream({
    start(controller) {
      source = controller
    },
  })
  const request = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(response, { headers: { 'Content-Type': 'text/event-stream' } })
  )
  const pending = collect()
  await setImmediate()
  const send = (frame) => source.enqueue(new TextEncoder().encode(frame))
  t.mock.timers.tick(89_000)
  send('data: ' + JSON.stringify(choice({ content: 'progress' })) + '\n\n')
  await setImmediate()
  t.mock.timers.tick(89_000)
  send(': keepalive\n\n')
  await setImmediate()
  t.mock.timers.tick(1000)
  await assert.rejects(pending, (e) => e.localMessage?.key === 'replyTimedOut')

  const parent = new AbortController()
  const withFile = {
    ...body,
    messages: [
      { role: 'user', content: [{ type: 'image', source: { type: 'file', file_id: 'local' } }] },
    ],
  }
  const preparing = Array.fromAsync(
    streamCustomMessage(provider, withFile, parent.signal, () => new Promise(() => {}))
  )
  const stop = new DOMException('cancelled file', 'AbortError')
  parent.abort(stop)
  await assert.rejects(preparing, (e) => e === stop)
  assert.equal(request.mock.callCount(), 1)
})

test('truncated calls do not execute, and continuation sends only the existing assistant text followed by a user instruction', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    sse([
      choice(
        {
          tool_calls: [
            { index: 0, id: 'tool', function: { name: 'verify_circuit', arguments: '{"x":' } },
          ],
        },
        'length'
      ),
      '[DONE]',
    ])
  )
  const events = await collect({
    ...body,
    messages: [
      ...body.messages,
      { role: 'assistant', content: [{ type: 'text', text: '局部回答' }] },
    ],
  })
  assert.equal(events.at(-2).delta.stop_reason, 'max_tokens')
  assert.ok(!events.some((e) => e.content_block?.type === 'tool_use'))
  const messages = JSON.parse(request.mock.calls[0].arguments[1].body).messages
  assert.equal(messages.at(-2).content, '局部回答')
  assert.equal(messages.at(-1).role, 'user')
  assert.match(messages.at(-1).content, /继续/)
})
