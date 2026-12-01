import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'

const src = new URL('../src/', import.meta.url).href
globalThis.__API_ORIGIN__ = ''
const resolver = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(src) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url === src + 'services/chat/db.ts') {
      return { format: 'module', shortCircuit: true,
        source: 'export async function saveSession() {} export function loadFile() { throw Error("unexpected file reload") }' }
    }
    if (url === src + 'services/api/client.ts') {
      return { format: 'module', shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }) }
    }
    return next(url, context)
  },
})
const { saveCanvasEdit, sendMessage, stopReply, useChatStore } = await import('../src/services/chat/store.ts')
const { addDraftFiles, getDraft } = await import('../src/services/chat/drafts.ts')
const { useUploads } = await import('../src/services/attachments.ts')
const { conversationText, getSessionCanvas } = await import('../src/features/experiment/sessionCanvas.ts')
const { editGraph } = await import('../src/features/experiment/editorGraph.ts')
resolver.deregister()
delete globalThis.__API_ORIGIN__

// Publish each stream update immediately so a protocol marker displayed for one frame also fails.
globalThis.document = { visibilityState: 'hidden' }
globalThis.cancelAnimationFrame = () => {}
globalThis.Image = class {
  naturalWidth = 1
  naturalHeight = 1
  async decode() {}
}

const rows = [['S', 'E'], ['L1', 'L2', 'L3']]
const nets = [['S.b', 'E.a'], ['S.a', 'L1.a', 'L2.b', 'L3.a'], ['E.b', 'L1.b', 'L2.a', 'L3.b']]
const observation = { choice: false, diagrams: [{ label: '原图', rows, nets, openSwitches: ['S'] }] }
const circuit = {
  title: '三灯并联',
  components: rows.flatMap((ids, row) => ids.map(id => ({
    id, row, kind: id === 'S' ? 'switch' : id === 'E' ? 'cell' : 'lamp',
  }))),
  nets,
}
const dsml = (tool, input) => [
  '<｜DSML｜ calls>',
  `<｜DSML｜ invoke name="${tool}">`,
  ...Object.entries(input).map(([name, value]) =>
    `<｜DSML｜ parameter name="${name}" string="${typeof value === 'string'}">${typeof value === 'string' ? value : JSON.stringify(value)}</｜DSML｜ parameter>`),
  '</｜DSML｜ invoke>',
  '</｜DSML｜ calls>',
].join('\n')
const envelope = dsml('compose_circuit', circuit)
const finalText = '闭合 S 后，三盏灯并联。'

const native = (name, input) => ({ type: 'tool_use', id: 'call_' + name, name, input })
function stream(blocks, { messageStop = true } = {}) {
  const events = [{ type: 'message_start', message: { role: 'assistant' } }]
  blocks.forEach((block, index) => {
    if (typeof block === 'string') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
      for (const text of block.match(/.{1,8}/gsu)) {
        events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })
      }
    } else {
      events.push({ type: 'content_block_start', index, content_block: block })
    }
    events.push({ type: 'content_block_stop', index })
  })
  events.push({ type: 'message_delta', delta: {
    stop_reason: blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
  } })
  if (messageStop) events.push({ type: 'message_stop' })
  return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''),
    { headers: { 'Content-Type': 'text/event-stream' } })
}

function currentWorkspace() {
  const { activeId, sessionCache } = useChatStore.getState()
  return getSessionCanvas(sessionCache[activeId], key => key).drawing?.workspace
}

async function sendPhoto(t, responseBlocks, firstResponse = stream([native('read_uploaded_circuits', observation)])) {
  const requests = [], files = [], visible = [], drawingsAtRequest = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/files')) {
      files.push(init.body.get('file'))
      return Response.json({ id: 'file-question' })
    }
    if (url.endsWith('/circuit-teaching-skill')) {
      return Response.json({ id: 'middle-school-circuits', protocol: 1, instructions: '按图绘制。' })
    }
    assert.equal(url, '/anthropic/v1/messages')
    requests.push(JSON.parse(init.body))
    drawingsAtRequest.push(currentWorkspace())
    return requests.length === 1 ? firstResponse : stream(responseBlocks(requests.length))
  })
  useChatStore.setState({ ready: true, activeId: null })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yR9sAAAAASUVORK5CYII=', 'base64')
  assert.equal(addDraftFiles(null, [new File([png], 'question.png', { type: 'image/png' })], ''), null)
  const attachment = getDraft(null).attachments[0]
  await t.waitFor(() => assert.equal(useUploads.getState().tasks[attachment.id]?.status, 'done'))
  const unsubscribe = useChatStore.subscribe(({ activeId, sessionCache }) => {
    const reply = sessionCache[activeId]?.messages.at(-1)
    if (reply?.role === 'assistant') visible.push(conversationText(reply))
  })
  t.after(unsubscribe)
  assert.equal(sendMessage(null), true)
  await t.waitFor(() => assert.equal(Object.keys(useChatStore.getState().streaming).length, 0))
  const { activeId, sessionCache } = useChatStore.getState()
  const reply = sessionCache[activeId].messages.at(-1)
  assert.deepEqual(files.map(f => f.name), ['question.png'])
  assert.deepEqual(requests[0].messages.at(-1).content[0], {
    type: 'image', source: { type: 'file', file_id: 'file-question' },
  })
  assert.ok(requests[0].tools.some(tool => tool.name === 'read_uploaded_circuits'))
  const leak = visible.find(text => /DSML|[｜|]|compose_circuit/.test(text))
  assert.equal(leak, undefined, `displayed protocol text: ${leak?.slice(0, 80)}`)
  return { requests, reply, drawingsAtRequest }
}

const nativeCompose = native('compose_circuit', circuit)
for (const [name, blocks] of [
  ['an uploaded image draws the recorded circuit from a tool call streamed in text', [envelope]],
  ['a native call and its streamed text duplicate draw only once', [envelope, nativeCompose]],
  ['an ordinary native tool call still draws an uploaded image', [nativeCompose]],
]) {
  test(name, async t => {
    const { requests, reply, drawingsAtRequest } = await sendPhoto(t, round => round === 2 ? blocks : [finalText])
    assert.equal(reply.status, 'done', reply.error?.message)
    assert.equal(requests.length, 3)
    assert.equal(drawingsAtRequest[1], undefined)
    assert.equal(drawingsAtRequest[2]?.graphs[0].title, circuit.title)
    assert.ok(requests[1].tools.some(tool => tool.name === 'compose_circuit'))
    const calls = requests[2].messages.at(-2).content.filter(b => b.type === 'tool_use')
    const results = requests[2].messages.at(-1).content
    assert.equal(calls.length, 1)
    assert.equal(results.length, 1)
    const [call] = calls
    assert.equal(call.name, 'compose_circuit')
    if (blocks.includes(nativeCompose)) assert.equal(call.id, nativeCompose.id)
    assert.equal(results[0].tool_use_id, call.id)
    assert.ok(!results[0].is_error, results[0].content)
    assert.equal(reply.workspace.graphs.length, 1)
    const graph = reply.workspace.graphs[0]
    assert.equal(graph.title, circuit.title)
    assert.deepEqual(graph.parts.filter(p => p.kind === 'lamp').map(p => p.id).sort(), ['L1', 'L2', 'L3'])
    assert.ok(graph.wires.length > 0)
    assert.equal(conversationText(reply), finalText)
  })
}

test('an initial progress message must lead to a reading or a bounded failure', async t => {
  const progress = ['正在读图。']
  const { requests, reply } = await sendPhoto(t, () => progress, stream(progress))
  assert.equal(requests.length, 2)
  assert.ok(requests[1].tools.some(tool => tool.name === 'read_uploaded_circuits'))
  assert.equal(reply.status, 'error')
  assert.match(reply.error.message, /读图/)
  assert.equal(reply.workspace, undefined)
})

test('a specific clarification can complete the first photo round without a drawing', async t => {
  const question = 'L2 右端的交点有实心点吗？'
  const clarify = ['```circuit', JSON.stringify({ action: 'clarify', question }), '```'].join('\n')
  const { requests, reply } = await sendPhoto(t, () => [clarify], stream([clarify]))
  assert.equal(requests.length, 1)
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.ok(conversationText(reply).includes(question))
  assert.equal(reply.workspace, undefined)
})

test('a tool_use stop reason without message_stop fails before committing the requested tool', async t => {
  const incomplete = stream([native('read_uploaded_circuits', observation)], { messageStop: false })
  const { requests, reply } = await sendPhoto(t, () => [finalText], incomplete)
  assert.equal(requests.length, 1)
  assert.equal(reply.status, 'error')
  assert.equal(reply.error.kind, 'interrupted')
  assert.equal(reply.workspace, undefined)
})

for (const [name, content] of [
  ['a truncated call', envelope.slice(0, envelope.indexOf('</｜DSML｜ invoke>'))],
  ['a call quoted in prose', '下面是示例。\n' + envelope],
  ['a progress message without drawing', '我正在读图。'],
]) {
  test(`repeating ${name} finishes promptly without committing a canvas`, async t => {
    const { requests, reply } = await sendPhoto(t, () => [content])
    assert.equal(reply.status, 'error')
    assert.equal(reply.workspace, undefined)
    assert.ok(requests.length <= 3, `sent ${requests.length} model requests`)
  })
}

const rewired = {
  ...circuit,
  nets: nets.map(net => net.map(pin => pin === 'L2.a' ? 'L2.b' : pin === 'L2.b' ? 'L2.a' : pin)),
}
const readWithDrawing = (drawing, format = native) => stream([format('read_uploaded_circuits', { ...observation, drawing })])

for (const format of [native, dsml]) {
  test(`a single uploaded diagram is visible after the first model request (${format.name})`, async t => {
    const { requests, reply, drawingsAtRequest } = await sendPhoto(t, () => [finalText], readWithDrawing(circuit, format))
    assert.equal(drawingsAtRequest[1]?.graphs[0].title, circuit.title)
    assert.equal(requests.length, 2)
    const readTool = requests[0].tools.find(tool => tool.name === 'read_uploaded_circuits')
    assert.ok(readTool.input_schema.properties.drawing)
    assert.equal(reply.status, 'done', reply.error?.message)
    assert.equal(conversationText(reply), finalText)
  })
}

test('an invalid drawing submitted with its reading stays hidden until corrected', async t => {
  const { requests, reply, drawingsAtRequest } = await sendPhoto(t,
    round => round === 2 ? [nativeCompose] : [finalText], readWithDrawing(rewired))
  assert.equal(requests.length, 3)
  assert.equal(requests[1].messages.at(-1).content[0].is_error, true)
  assert.ok(requests[1].tools.some(tool => tool.name === 'compose_circuit'))
  assert.equal(drawingsAtRequest[1], undefined)
  assert.equal(drawingsAtRequest[2]?.graphs[0].title, circuit.title)
  assert.equal(reply.status, 'done', reply.error?.message)
})

test('manual switch edits remain on screen throughout the streamed answer', async t => {
  let edited
  const updates = []
  const { reply } = await sendPhoto(t, round => {
    if (round === 2) return [nativeCompose]
    const workspace = currentWorkspace()
    if (workspace && !edited) {
      edited = {
        ...workspace,
        graphs: workspace.graphs.map(graph => ({
          ...graph, parts: graph.parts.map(part => part.id === 'S' ? { ...part, closed: true } : part),
        })),
      }
      saveCanvasEdit(useChatStore.getState().activeId, edited, workspace)
      const unsubscribe = useChatStore.subscribe(() => updates.push(currentWorkspace()))
      t.after(unsubscribe)
    }
    return [finalText]
  })
  assert.ok(edited, 'the diagram must already be editable when the answer request starts')
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(conversationText(reply), finalText)
  assert.ok(updates.length > 1)
  assert.ok(updates.every(workspace => workspace === edited), 'an answer update replaced the edited drawing')
  assert.equal(currentWorkspace(), edited)
})

test('a later model redraw preserves manual edits made to the verified diagram', async t => {
  let edited
  const { reply } = await sendPhoto(t, round => {
    if (round === 2) return [nativeCompose]
    if (round === 3) {
      const workspace = currentWorkspace()
      assert.ok(workspace, 'missing diagram before redraw')
      edited = {
        ...workspace,
        graphs: workspace.graphs.map(graph => ({ ...graph, title: '学生编辑' })),
      }
      saveCanvasEdit(useChatStore.getState().activeId, edited, workspace)
      return [native('compose_circuit', { ...circuit, title: '模型重画' })]
    }
    return [finalText]
  })
  assert.ok(edited)
  assert.equal(currentWorkspace(), edited)
  assert.equal(reply.status, 'error')
  assert.match(reply.error.message, /画布/)
})

test('switching to option B during a redraw preserves the selection through the answer', async t => {
  const optionRows = [['E'], ['L1', 'L2']]
  const diagrams = [
    { label: 'A', rows: optionRows, nets: [['E.a', 'L1.a'], ['L1.b', 'L2.a'], ['L2.b', 'E.b']] },
    { label: 'B', rows: optionRows, nets: [['E.a', 'L1.a', 'L2.a'], ['E.b', 'L1.b', 'L2.b']] },
  ]
  const components = [
    { id: 'E', kind: 'cell', row: 0 }, { id: 'L1', kind: 'lamp', row: 1 }, { id: 'L2', kind: 'lamp', row: 1 },
  ]
  const compose = native('compose_circuits', {
    circuits: diagrams.map(({ label, nets }) => ({ title: label, components, nets })),
  })
  const options = [
    { label: 'A', correct: false, reason: '两灯首尾串接。' },
    { label: 'B', correct: true, reason: '两灯各跨电源两端。' },
  ]
  const { reply, drawingsAtRequest } = await sendPhoto(t, round => {
    if (round === 2) return [compose]
    if (round === 3) {
      const workspace = currentWorkspace()
      saveCanvasEdit(useChatStore.getState().activeId, editGraph(workspace, 1, workspace.graphs[1]), workspace)
      return [compose]
    }
    return [native('answer_uploaded_options', { options })]
  }, stream([native('read_uploaded_circuits', { choice: true, diagrams })]))
  assert.deepEqual(drawingsAtRequest[2]?.graphs.map(g => g.title), ['A', 'B'])
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(drawingsAtRequest[3]?.active, 1)
  assert.equal(currentWorkspace().active, 1)
  for (const { reason } of options) assert.ok(conversationText(reply).includes(reason))
})

for (const [reason, status] of [['stopped', 'stopped'], ['interrupted', 'error']]) {
  test(`the verified diagram stays visible when the answer is ${reason}`, async t => {
    const { reply, drawingsAtRequest } = await sendPhoto(t, round => {
      if (round === 2) return [nativeCompose]
      if (status === 'stopped') stopReply(useChatStore.getState().activeId)
      throw new TypeError('simulated interrupted request')
    })
    const shown = drawingsAtRequest[2]
    assert.equal(shown?.graphs[0].title, circuit.title)
    assert.equal(reply.status, status)
    assert.equal(currentWorkspace(), shown)
  })
}

test('repeating the same invalid wiring stops after one correction and shows the validation error', async t => {
  const { requests, reply } = await sendPhoto(t, () => [native('compose_circuit', rewired)])
  assert.equal(requests.length, 3)
  assert.equal(requests[2].messages.at(-1).content[0].is_error, true)
  assert.equal(reply.status, 'error')
  assert.match(reply.error.message, /物理端子接线与原图记录不一致/)
  assert.equal(reply.workspace, undefined)
})

test('a corrected tool call after a rejected wiring can still finish the drawing', async t => {
  const rounds = [[native('compose_circuit', rewired)], [nativeCompose], [finalText]]
  const { requests, reply } = await sendPhoto(t, round => rounds[round - 2] ?? [finalText])
  assert.equal(requests.length, 4)
  assert.equal(requests[2].messages.at(-1).content[0].is_error, true)
  assert.ok(!requests[3].messages.at(-1).content[0].is_error)
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(reply.workspace.graphs[0].title, circuit.title)
  assert.equal(conversationText(reply), finalText)
})
