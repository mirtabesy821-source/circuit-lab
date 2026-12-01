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
    if (url === src + 'services/printedCircuitPhoto.ts') {
      return { format: 'module', shortCircuit: true,
        source: 'export const reader = { async read() {} }; export const readPrintedCircuitPhoto = (...args) => reader.read(...args)' }
    }
    if (url === src + 'services/chat/db.ts') {
      return { format: 'module', shortCircuit: true,
        source: 'const stored = new Map(); export async function saveSession(_session, files = []) { for (const f of files) stored.set(f.id, f.blob) } export async function loadFile(id) { return stored.get(id) }' }
    }
    if (url === src + 'services/api/client.ts') {
      return { format: 'module', shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }) }
    }
    return next(url, context)
  },
})
const { continueReply, regenerateReply, retryUpload, saveCanvasEdit, sendMessage, stopReply, useChatStore } = await import('../src/services/chat/store.ts')
const { useSettings } = await import('../src/services/settings.ts')
const { addDraftFiles, getDraft, setDraftText } = await import('../src/services/chat/drafts.ts')
const { useUploads } = await import('../src/services/attachments.ts')
const { conversationText, getSessionCanvas } = await import('../src/features/experiment/sessionCanvas.ts')
const { editGraph } = await import('../src/features/experiment/editorGraph.ts')
const { reader } = await import('../src/services/printedCircuitPhoto.ts')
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
const cloudInstructions = 'Cloud teaching rules fixture 1729.'

const native = (name, input) => ({ type: 'tool_use', id: 'call_' + name, name, input })
function stream(blocks, { messageStop = true, stopReason } = {}) {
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
    stop_reason: stopReason ?? (blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn'),
  } })
  if (messageStop) events.push({ type: 'message_stop' })
  return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''),
    { headers: { 'Content-Type': 'text/event-stream' } })
}

function currentWorkspace() {
  const { activeId, sessionCache } = useChatStore.getState()
  return getSessionCanvas(sessionCache[activeId], key => key).drawing?.workspace
}

async function sendPhoto(t, responseBlocks, firstResponse = stream([native('read_uploaded_circuits', observation)]),
  { sessionId = null, fileId = 'file-question', prompt = '', expectLocal = false, stoppedBeforeRequest = false } = {}) {
  const requests = [], files = [], visible = [], drawingsAtRequest = [], timingsAtRequest = [], skillLoads = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/files')) {
      files.push(init.body.get('file'))
      return Response.json({ id: fileId })
    }
    if (url.endsWith('/circuit-teaching-skill')) {
      skillLoads.push(requests.length)
      return Response.json({ id: 'middle-school-circuits', protocol: 1, instructions: cloudInstructions })
    }
    assert.equal(url, '/anthropic/v1/messages')
    requests.push(JSON.parse(init.body))
    drawingsAtRequest.push(currentWorkspace())
    const state = useChatStore.getState()
    timingsAtRequest.push(state.sessionCache[state.activeId].messages.at(-1).photoTiming)
    if (requests.length === 1) return typeof firstResponse === 'function' ? firstResponse() : firstResponse
    const response = responseBlocks(requests.length)
    return response instanceof Response ? response : stream(response)
  })
  useChatStore.setState({ ready: true, activeId: sessionId })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yR9sAAAAASUVORK5CYII=', 'base64')
  setDraftText(sessionId, prompt)
  assert.equal(addDraftFiles(sessionId, [new File([png], 'question.png', { type: 'image/png' })], ''), null)
  const attachment = getDraft(sessionId).attachments[0]
  await t.waitFor(() => assert.equal(useUploads.getState().tasks[attachment.id]?.status, 'done'))
  const unsubscribe = useChatStore.subscribe(({ activeId, sessionCache }) => {
    const reply = sessionCache[activeId]?.messages.at(-1)
    if (reply?.role === 'assistant') visible.push(conversationText(reply))
  })
  t.after(unsubscribe)
  assert.equal(sendMessage(sessionId), true)
  await t.waitFor(() => assert.equal(Object.keys(useChatStore.getState().streaming).length, 0))
  const { activeId, sessionCache } = useChatStore.getState()
  const reply = sessionCache[activeId].messages.at(-1)
  assert.deepEqual(files.map(f => f.name), ['question.png'])
  if (stoppedBeforeRequest) {
    assert.equal(requests.length, 0)
  } else {
    assert.deepEqual(requests[0].messages.at(-1).content[0], {
      type: 'image', source: { type: 'file', file_id: fileId },
    })
    if (!expectLocal) assert.ok(requests[0].tools.some(tool => tool.name === 'read_uploaded_circuits'))
  }
  const leak = visible.find(text => /DSML|[｜|]|compose_circuit/.test(text))
  assert.equal(leak, undefined, `displayed protocol text: ${leak?.slice(0, 80)}`)
  return { requests, reply, drawingsAtRequest, timingsAtRequest, skillLoads, sessionId: activeId }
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
    assert.equal(reply.photoTiming.requestsToDrawing, 2)
    assert.ok(requests[1].tools.some(tool => tool.name === 'compose_circuit'))
    assert.ok(requests[2].messages.every(m => m.role === 'latest_reminder' ||
      Array.isArray(m.content) && m.content.every(b => !['tool_use', 'tool_result', 'thinking'].includes(b.type))))
    assert.ok(requests[2].messages.at(-1).content.find(b => b.type === 'text').text.includes(circuit.title))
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
const localObservation = {
  choice: false,
  diagrams: [{
    label: '原图', rows: [['E', 'S'], ['L1', 'L2', 'L3']], openSwitches: ['S'],
    nets: [['E.a', 'S.b'], ['E.b', 'L1.a', 'L2.b', 'L3.a'], ['S.a', 'L1.b', 'L2.a', 'L3.b']],
  }],
  drawing: {
    title: '原图接线',
    components: [
      { id: 'E', kind: 'cell', flipped: true }, { id: 'S', kind: 'switch', flipped: true },
      ...['L1', 'L2', 'L3'].map(id => ({ id, kind: 'lamp' })),
    ],
    bridges: [{ pin: 'L1.a', row: 1, side: 'below' }, { pin: 'L1.b', row: 1, side: 'above' }],
  },
}
const recordVoltage = native('record_photo_values', { values: [{ id: 'E', voltage: 6, sourceText: '电源电压恒为6 V' }] })

test('local wiring reaches the editable canvas before any model request and survives edits during the answer', async t => {
  const local = t.mock.method(reader, 'read', async (blob, signal) => {
    assert.ok(blob instanceof Blob && blob.size > 0)
    assert.equal(signal.aborted, false)
    return localObservation
  })
  let edited
  const { requests, reply, drawingsAtRequest, timingsAtRequest, skillLoads } = await sendPhoto(t, () => assert.fail('unexpected additional round'), () => {
    const before = currentWorkspace()
    assert.equal(before.graphs[0].title, localObservation.drawing.title)
    edited = { ...before, graphs: before.graphs.map(g => ({ ...g, title: '学生已修改' })) }
    saveCanvasEdit(useChatStore.getState().activeId, edited, before)
    return stream([finalText, recordVoltage])
  }, { expectLocal: true, prompt: '请回答题图中的四问。' })
  assert.equal(local.mock.callCount(), 1)
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(requests.length, 1)
  assert.deepEqual(skillLoads, [])
  assert.deepEqual(requests[0].tools.map(tool => tool.name), ['record_photo_values'])
  assert.deepEqual(requests[0].thinking, { type: 'enabled' })
  assert.equal(requests[0].output_config, undefined)
  assert.ok(requests[0].system.length < 1500)
  const answerText = requests[0].messages.at(-1).content.find(b => b.type === 'text').text
  assert.ok(answerText.includes('请回答题图中的四问。'))
  const evidence = JSON.parse(answerText.split('\n').find(line => line.startsWith('{"diagrams"')))
  assert.deepEqual(evidence.diagrams, localObservation.diagrams)
  assert.deepEqual(evidence.graphs[0].lampDirectionsWithSwitchesClosed, { L1: '向左', L2: '向右', L3: '向左' })
  assert.ok(!/resistance|voltage/.test(JSON.stringify(evidence)))
  assert.equal(drawingsAtRequest[0].graphs[0].parts.find(p => p.id === 'E').flipped, true)
  assert.deepEqual(timingsAtRequest[0], {
    drawingMs: reply.photoTiming.drawingMs, requestsToDrawing: 0, firstRequestMs: undefined, firstResponseMs: undefined,
  })
  assert.ok(reply.photoTiming.firstRequestMs >= reply.photoTiming.drawingMs)
  assert.ok(reply.photoTiming.firstResponseMs >= reply.photoTiming.firstRequestMs)
  assert.ok(reply.photoTiming.totalMs >= reply.photoTiming.firstResponseMs)
  assert.equal(currentWorkspace(), edited)
  assert.equal(currentWorkspace().graphs[0].parts.find(p => p.id === 'E').params?.voltage, undefined)
  assert.equal(conversationText(reply), finalText)
})

for (const [name, blocks, expectedVoltage, expectedStatus] of [
  ['records a quoted supply voltage after the answer', [finalText, recordVoltage], 6, 'done'],
  ['keeps unresolved values empty', [finalText], undefined, 'done'],
  ['retains the answer when a submitted value fails validation', [finalText,
    native('record_photo_values', { values: [{ id: 'S', voltage: 6, sourceText: '6 V' }] })], undefined, 'done'],
  ['rejects a value-only response without an answer', [recordVoltage], undefined, 'error'],
]) {
  test('local photo ' + name + ' in one model request', async t => {
    t.mock.method(reader, 'read', async () => localObservation)
    const { requests, reply, drawingsAtRequest } = await sendPhoto(t, () => assert.fail(), stream(blocks), { expectLocal: true })
    assert.equal(drawingsAtRequest[0].graphs[0].parts.find(p => p.id === 'E').params?.voltage, undefined)
    assert.equal(requests.length, 1)
    assert.equal(reply.status, expectedStatus, reply.error?.message)
    const parts = currentWorkspace().graphs[0].parts
    assert.equal(parts.find(p => p.id === 'E').params?.voltage, expectedVoltage)
    assert.ok(parts.filter(p => p.kind === 'lamp').every(p => p.params?.resistance === undefined))
    if (expectedStatus === 'done') assert.equal(conversationText(reply), finalText)
  })
}

test('local inquiry preserves the student prediction lock and honors enabled search', async t => {
  const { inquiryMode, search } = useSettings.getState()
  useSettings.setState({ inquiryMode: true, search: true })
  t.after(() => useSettings.setState({ inquiryMode, search }))
  t.mock.method(reader, 'read', async () => localObservation)
  const question = '先预测闭合开关后三盏灯的状态。'
  const { requests, reply, skillLoads } = await sendPhoto(t, () => [question],
    stream([native('set_inquiry_prompt', { question, options: ['全亮', '全灭'], targetAction: '闭合 S', lockControls: true })]),
    { expectLocal: true })
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(reply.photoTiming.requestsToDrawing, 0)
  assert.deepEqual(skillLoads, [0])
  assert.ok(requests[0].system.includes(cloudInstructions))
  const names = requests[0].tools.map(tool => tool.name)
  for (const name of ['deepseek_web_search', 'set_inquiry_prompt', 'highlight_clue']) assert.ok(names.includes(name))
  for (const name of ['read_uploaded_circuits', 'compose_circuit', 'edit_circuit']) assert.ok(!names.includes(name))
  assert.equal(currentWorkspace().graphs[0].inquiry.question, question)
  assert.equal(currentWorkspace().graphs[0].inquiry.lockControls, true)
})

test('a rejected local wiring observation starts the full image reading with a fresh validator', async t => {
  t.mock.method(reader, 'read', async () => ({ ...observation, drawing: rewired }))
  const { requests, reply, drawingsAtRequest } = await sendPhoto(t, () => [finalText], readWithDrawing(circuit))
  assert.equal(drawingsAtRequest[0], undefined)
  assert.deepEqual(requests[0].tools.map(tool => tool.name), ['read_uploaded_circuits'])
  assert.equal(reply.photoTiming.requestsToDrawing, 1)
  assert.equal(reply.status, 'done', reply.error?.message)
})

test('retrying a failed upload on the same local reply answers the currently edited wiring', async t => {
  const local = t.mock.method(reader, 'read', async () => localObservation)
  const { sessionId, reply, requests } = await sendPhoto(t, () => [finalText], stream([finalText]), { expectLocal: true })
  const before = currentWorkspace()
  const altered = { ...before, graphs: before.graphs.map(g => ({
    ...g, title: '学生已剪线', wires: g.wires.filter(([a, b]) => ![a, b].includes('L1.a')),
  })) }
  saveCanvasEdit(sessionId, altered, before)
  const { sessionCache } = useChatStore.getState()
  const session = sessionCache[sessionId]
  useChatStore.setState({ sessionCache: { ...sessionCache, [sessionId]: {
    ...session, messages: session.messages.map(m => m.id === reply.id ? { ...m,
      status: 'error', stopReason: undefined, blocks: [], error: { kind: 'upload', message: 'upload failed' },
    } : m),
  } } })
  retryUpload(sessionId, reply.id)
  await t.waitFor(() => assert.equal(Object.keys(useChatStore.getState().streaming).length, 0))
  assert.equal(local.mock.callCount(), 1)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1].tools, [])
  const answer = requests[1].messages.at(-1).content.find(b => b.type === 'text').text
  const evidence = JSON.parse(answer.split('\n').find(line => line.startsWith('{"graphs"')))
  assert.equal(evidence.graphs[0].title, '学生已剪线')
  assert.deepEqual(evidence.graphs[0].wires, altered.graphs[0].wires)
  assert.equal(evidence.graphs[0].lampDirectionsWithSwitchesClosed.L1, undefined)
  assert.equal(currentWorkspace(), altered)
  assert.equal(useChatStore.getState().sessionCache[sessionId].messages.at(-1).status, 'done')
})

test('regenerating an older local photo reads its stored original into a new reply branch', async t => {
  const dbDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {} })
  t.after(() => { if (dbDescriptor) Object.defineProperty(globalThis, 'indexedDB', dbDescriptor); else delete globalThis.indexedDB })
  const local = t.mock.method(reader, 'read', async () => localObservation)
  const { sessionId, reply, requests } = await sendPhoto(t, () => [finalText], stream([finalText]), { expectLocal: true })
  const before = currentWorkspace()
  const edited = { ...before, graphs: before.graphs.map(g => ({ ...g, title: '既有答复上的修改' })) }
  saveCanvasEdit(sessionId, edited, before)
  regenerateReply(sessionId, reply.id)
  await t.waitFor(() => assert.equal(Object.keys(useChatStore.getState().streaming).length, 0))
  assert.equal(local.mock.callCount(), 2)
  assert.ok(local.mock.calls[1].arguments[0] === local.mock.calls[0].arguments[0])
  assert.equal(requests.length, 2)
  const messages = useChatStore.getState().sessionCache[sessionId].messages
  assert.equal(messages.find(m => m.id === reply.id).workspace, edited)
  assert.notEqual(messages.at(-1).id, reply.id)
  assert.equal(messages.at(-1).photoTiming.requestsToDrawing, 0)
  assert.equal(currentWorkspace().graphs[0].title, localObservation.drawing.title)
})

test('stopping local recognition prevents publication and model requests', async t => {
  t.mock.method(reader, 'read', async () => {
    stopReply(useChatStore.getState().activeId)
    return localObservation
  })
  const { reply } = await sendPhoto(t, () => assert.fail(), () => assert.fail(), { stoppedBeforeRequest: true })
  assert.equal(reply.status, 'stopped')
  assert.equal(reply.workspace, undefined)
})

test('a model refusal hides a locally traced diagram', async t => {
  t.mock.method(reader, 'read', async () => localObservation)
  const { reply } = await sendPhoto(t, () => assert.fail(), stream(['无法回答。'], { stopReason: 'refusal' }), { expectLocal: true })
  assert.equal(reply.stopReason, 'refusal')
  assert.equal(currentWorkspace(), undefined)
})

test('follow-up photos isolate the current reading, restore history for the answer, and record first-drawing time', async t => {
  let sessionId
  const previousPrompt = 'first image question'
  const currentPrompt = 'follow-up image question'
  await t.test('establish the previous answered photo', async t => {
    const previous = await sendPhoto(t, () => [finalText], readWithDrawing(circuit),
      { fileId: 'file-previous', prompt: previousPrompt })
    assert.equal(previous.reply.status, 'done')
    sessionId = previous.sessionId
  })
  let firstTiming
  const { requests, reply } = await sendPhoto(t, () => {
    firstTiming = useChatStore.getState().sessionCache[sessionId].messages.at(-1).photoTiming
    return [finalText]
  }, readWithDrawing(circuit), { sessionId, fileId: 'file-current', prompt: currentPrompt })
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(requests.length, 2)
  const [reading, answer] = requests
  assert.deepEqual(reading.messages, [{ role: 'user', content: [
    { type: 'image', source: { type: 'file', file_id: 'file-current' } },
    { type: 'text', text: currentPrompt },
  ] }])
  const questions = answer.messages.filter(message => message.role === 'user' &&
    Array.isArray(message.content) && message.content.some(block => block.type === 'image'))
  assert.deepEqual(questions.map(q => q.content.find(b => b.type === 'image').source.file_id),
    ['file-previous', 'file-current'])
  assert.equal(questions[0].content.find(b => b.type === 'text').text, previousPrompt)
  assert.ok(questions[1].content.find(b => b.type === 'text').text.includes(currentPrompt))
  assert.equal(firstTiming.requestsToDrawing, 1)
  assert.ok(firstTiming.firstRequestMs >= 0 && firstTiming.firstResponseMs >= firstTiming.firstRequestMs)
  assert.ok(firstTiming.drawingMs >= firstTiming.firstResponseMs)
  assert.equal(firstTiming.totalMs, undefined)
  assert.deepEqual(reply.photoTiming, { ...firstTiming, totalMs: reply.photoTiming.totalMs })
  assert.ok(reply.photoTiming.totalMs >= firstTiming.drawingMs)
})

test('a compact first reading draws from the recorded rows and nets, then restores the full answer request', async t => {
  const { search } = useSettings.getState()
  useSettings.setState({ search: true })
  t.after(() => useSettings.setState({ search }))
  const drawing = {
    title: circuit.title,
    components: [
      { id: 'E', kind: 'cell', flipped: true, params: { voltage: 6 } },
      { id: 'S', kind: 'switch', flipped: true },
      ...['L1', 'L2', 'L3'].map(id => ({ id, kind: 'lamp' })),
    ],
    bridges: [{ pin: 'L1.a', row: 1, side: 'below' }, { pin: 'L1.b', row: 1, side: 'above' }],
  }
  const diagram = {
    label: '原图', rows: [['E', 'S'], ['L1', 'L2', 'L3']], openSwitches: ['S'],
    nets: [['E.a', 'S.b'], ['E.b', 'L1.a', 'L2.b', 'L3.a'], ['S.a', 'L1.b', 'L2.a', 'L3.b']],
  }
  const first = stream([native('read_uploaded_circuits', { choice: false, diagrams: [{ ...diagram,
    label: circuit.title,
    rows: diagram.rows.map(row => row.map(id => {
      const component = drawing.components.find(component => component.id === id)
      return { id, kind: component.kind, ...(component.flipped ? { aSide: 'right' } : {}), params: component.params }
    })),
    bridges: drawing.bridges,
  }] })])
  const { requests, reply, drawingsAtRequest, skillLoads } = await sendPhoto(t, () => [finalText], first)
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(requests.length, 2)
  assert.deepEqual(skillLoads, [1])
  const graph = drawingsAtRequest[1].graphs[0]
  assert.equal(graph.title, circuit.title)
  assert.equal(graph.parts.find(p => p.id === 'E').flipped, true)
  assert.equal(graph.parts.find(p => p.id === 'S').closed, false)
  const [read, answer] = requests
  assert.deepEqual(read.tools.map(tool => tool.name), ['read_uploaded_circuits'])
  const schema = read.tools[0].input_schema.properties
  assert.equal(schema.drawing, undefined)
  const componentSchema = schema.diagrams.items.properties.rows.items.items.properties
  for (const key of ['id', 'kind', 'aSide']) assert.ok(componentSchema[key])
  assert.ok(read.system.length > 0 && read.system.length < 1500)
  assert.ok(!read.system.includes(cloudInstructions))
  assert.ok(!JSON.stringify(read.messages).includes('graphTitles'))
  assert.deepEqual(read.thinking, { type: 'disabled' })
  assert.equal(read.output_config, undefined)
  assert.equal(read.title, undefined)
  assert.ok(answer.system.includes(cloudInstructions))
  assert.deepEqual(answer.thinking, { type: 'enabled' })
  assert.equal(answer.output_config, undefined)
  assert.ok(answer.tools.some(tool => tool.name === 'deepseek_web_search'))
  assert.ok(answer.messages.some(message => Array.isArray(message.content) &&
    message.content.some(part => part.type === 'image' && part.source.file_id === 'file-question')))
})

test('a compact drawing with a conflicting explicit row can be corrected using the reading', async t => {
  const wrongRow = {
    title: circuit.title,
    components: circuit.components.map(({ id, kind }) => id === 'L1' ? { id, kind, row: 0 } : { id, kind }),
  }
  const { requests, reply, drawingsAtRequest } = await sendPhoto(t,
    round => round === 2 ? [nativeCompose] : [finalText], readWithDrawing(wrongRow))
  assert.ok(JSON.parse(requests[1].messages.at(-1).content.split('\n').at(-1)).results[0].is_error)
  assert.deepEqual(requests[1].output_config, { effort: 'low' })
  assert.equal(drawingsAtRequest[1], undefined)
  assert.equal(drawingsAtRequest[2]?.graphs[0].title, circuit.title)
  assert.equal(reply.status, 'done', reply.error?.message)
})

test('a truncated independent photo answer continues with only its signed answer prefix', async t => {
  const transcription = '正在抄录元件。', firstAnswer = '闭合开关后，', remainder = '三灯并联。'
  const signed = { type: 'thinking', thinking: '分析已核对的接线。', signature: 'answer-signed-block' }
  const first = stream([transcription, native('read_uploaded_circuits', { ...observation, drawing: circuit })])
  const { sessionId, reply, requests } = await sendPhoto(t, round => round === 2
    ? stream([signed, firstAnswer], { stopReason: 'max_tokens' }) : [remainder], first)
  assert.equal(reply.stopReason, 'max_tokens')
  assert.equal(reply.prefix, true)
  assert.ok(!JSON.stringify(reply.blocks).includes(transcription))
  const before = currentWorkspace()
  continueReply(sessionId, reply.id)
  await t.waitFor(() => assert.equal(Object.keys(useChatStore.getState().streaming).length, 0))
  assert.equal(requests.length, 3)
  const continuation = requests[2]
  const prefix = continuation.messages.at(-1)
  assert.equal(prefix.role, 'assistant')
  assert.deepEqual(prefix.content, [signed, { type: 'text', text: firstAnswer }])
  assert.ok(continuation.messages.some(m => Array.isArray(m.content) &&
    m.content.some(b => b.type === 'image' && b.source.file_id === 'file-question')))
  assert.ok(!JSON.stringify(continuation.messages).includes(transcription))
  assert.equal(currentWorkspace(), before)
  assert.ok(conversationText(useChatStore.getState().sessionCache[sessionId].messages.at(-1)).includes(remainder))
})

for (const format of [native, dsml]) {
  test(`a single uploaded diagram is visible after the first model request (${format.name})`, async t => {
    const { requests, reply, drawingsAtRequest } = await sendPhoto(t, () => [finalText], readWithDrawing(circuit, format))
    assert.equal(drawingsAtRequest[1]?.graphs[0].title, circuit.title)
    assert.equal(requests.length, 2)
    const readTool = requests[0].tools.find(tool => tool.name === 'read_uploaded_circuits')
    assert.ok(readTool.input_schema.properties.diagrams.items.properties.rows)
    assert.equal(reply.status, 'done', reply.error?.message)
    assert.equal(conversationText(reply), finalText)
  })
}

test('an invalid drawing submitted with its reading stays hidden until corrected', async t => {
  const { requests, reply, drawingsAtRequest } = await sendPhoto(t,
    round => round === 2 ? [nativeCompose] : [finalText], readWithDrawing(rewired))
  assert.equal(requests.length, 3)
  assert.ok(JSON.parse(requests[1].messages.at(-1).content.split('\n').at(-1)).results[0].is_error)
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
