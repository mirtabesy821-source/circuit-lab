import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { threeLampPaper } from './fixtures/printed-paper.mjs'
import { optionRegions, printedOptions } from './fixtures/printed-options.mjs'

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
        source: `
          export const stored = new Map(), writes = {}
          export async function saveSession(_session, files = []) {
            if (writes.paused) await writes.paused
            for (const file of files) stored.set(file.id, file.blob)
          }
          export async function loadFile(id) { return stored.get(id) }
        ` }
    }
    if (url === src + 'services/api/client.ts') {
      return { format: 'module', shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }) }
    }
    return next(url, context)
  },
})
const { continueReply, regenerateReply, retryUpload, saveCanvasEdit, sendMessage, sendRealLabPhoto, stopReply, useChatStore } = await import('../src/services/chat/store.ts')
const { stored, writes } = await import('../src/services/chat/db.ts')
const { useSettings } = await import('../src/services/settings.ts')
const { trialGateway } = await import('../src/services/api/hostedTrial.ts')
const { addDraftFiles, getDraft, setDraftText } = await import('../src/services/chat/drafts.ts')
const { useUploads } = await import('../src/services/attachments.ts')
const { conversationText, getSessionCanvas } = await import('../src/features/experiment/sessionCanvas.ts')
const { editGraph } = await import('../src/features/experiment/editorGraph.ts')
const { wireNodeGroups } = await import('../src/features/experiment/inspectCircuit.ts')
const { photoTimeAtSave, timePhotoRound } = await import('../src/services/chat/photoTiming.ts')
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

test('client round timing ignores empty protocol frames and separates initial thinking from wiring data', async () => {
  let ms = 625
  async function* chunks() {
    ms += 20
    yield { type: 'message_start' }
    ms += 10
    yield { type: 'content_block_start', content_block: { type: 'thinking', thinking: '' } }
    ms += 1
    yield { type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'private' } }
    ms += 99
    yield { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'private analysis' } }
    ms += 300
    yield { type: 'content_block_delta', delta: { type: 'text_delta', text: '{"private":"wiring"}' } }
    ms += 91
    throw Error('stream interrupted')
  }
  const timings = []
  await assert.rejects(Array.fromAsync(timePhotoRound(chunks(), 'correct', () => ms, round => timings.push(round))), /stream interrupted/)
  assert.deepEqual(timings.at(-1), { stage: 'correct', startedMs: 625, firstOutputMs: 130, firstContentMs: 430, durationMs: 521 })
  const unfinished = { rounds: [timings[1]] }
  assert.equal(photoTimeAtSave(unfinished, 812).rounds[0].durationMs, 187)
  assert.equal(unfinished.rounds[0].durationMs, undefined)
})

async function sendPhoto(t, responseBlocks, firstResponse = stream([native('read_uploaded_circuits', observation)]),
  { sessionId = null, fileId = 'file-question', prompt = '', raster, apiOrigin = '' } = {}) {
  if (raster) {
    const doc = globalThis.document
    const originalBitmap = globalThis.createImageBitmap
    globalThis.createImageBitmap = async () => ({ width: raster.width, height: raster.height, close() {} })
    globalThis.document = { ...doc, createElement(tag) {
      assert.equal(tag, 'canvas')
      return { getContext: () => ({ fillRect() {}, drawImage() {}, getImageData: () => raster }) }
    } }
    t.after(() => {
      globalThis.document = doc
      if (originalBitmap) globalThis.createImageBitmap = originalBitmap
      else delete globalThis.createImageBitmap
    })
  }
  const requests = [], files = [], visible = [], drawingsAtRequest = [], timingsAtRequest = [], skillLoads = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/files')) {
      assert.equal(url, apiOrigin + '/anthropic/v1/files')
      files.push(init.body.get('file'))
      return Response.json({ id: fileId })
    }
    if (url.endsWith('/circuit-teaching-skill')) {
      skillLoads.push(requests.length)
      return Response.json({ id: 'middle-school-circuits', protocol: 1, instructions: cloudInstructions })
    }
    assert.equal(url, apiOrigin + '/anthropic/v1/messages')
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
  assert.equal(addDraftFiles(sessionId, [new File([png], 'question.png', { type: 'image/png' })]), null)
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
  assert.deepEqual(requests[0].messages.at(-1).content[0], {
    type: 'image', source: { type: 'file', file_id: fileId },
  })
  if (!raster) assert.ok(requests[0].tools.some(tool => tool.name === 'read_uploaded_circuits'))
  const leak = visible.find(text => /DSML|[｜|]|compose_circuit/.test(text))
  assert.equal(leak, undefined, `displayed protocol text: ${leak?.slice(0, 80)}`)
  return { requests, reply, drawingsAtRequest, timingsAtRequest, skillLoads, sessionId: activeId }
}

const nativeCompose = native('compose_circuit', circuit)
test('checked photo keeps thinking enabled from the first read through corrections and the answer', async t => {
  const { thinking, search } = useSettings.getState()
  useSettings.setState({ thinking: true, search: true })
  t.after(() => useSettings.setState({ thinking, search }))
  const candidate = {
    label: '原图',
    rows: [[{ id: 'E', kind: 'cell', aSide: 'right', params: { voltage: 4.5 } },
      { id: 'S', kind: 'switch', aSide: 'right' }],
      ['L1', 'L2', 'L3'].map(id => ({ id, kind: 'lamp' }))],
    nets: [['E.right', 'S.left'], ['E.left', 'L1.left', 'L2.right', 'L3.left'],
      ['S.right', 'L1.right', 'L2.left', 'L3.right']],
    openSwitches: [], bridges: [{ row: 1, pin: 'L1.left', side: 'above' }, { row: 1, pin: 'L1.right', side: 'below' }],
  }
  const corrections = [
    { openSwitches: ['S'] },
    { bridges: [{ row: 1, pin: 'L1.left', side: 'below' }, { row: 1, pin: 'L1.right', side: 'above' }] },
  ]
  const reading = { type: 'thinking', thinking: '核对图中接线。', signature: 'signed-photo-read' }
  const { reply, requests, drawingsAtRequest } = await sendPhoto(t, round => round <= 3
    ? [JSON.stringify({ replace: corrections[round - 2] })] : [finalText],
    stream([reading, JSON.stringify(candidate)]), { raster: threeLampPaper() })
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.ok(requests[0].system.includes('"openSwitches":["S"]'))
  assert.ok(requests[0].system.includes('"rowGapRatio":0.37'))
  assert.deepEqual(requests[0].tools, [])
  assert.deepEqual(requests.map(request => request.thinking.type), ['enabled', 'enabled', 'enabled', 'enabled'])
  assert.deepEqual(reply.blocks.filter(block => block.type === 'thinking').map(block => block.thinking), [reading.thinking])
  assert.equal(requests[3].tools.some(tool => tool.name === 'deepseek_web_search'), false)
  assert.equal(requests[3].tools.some(tool => tool.name === 'deepseek_read_url'), false)
  assert.match(requests[3].system, /禁止在正文中出现 \.a\/\.b/)
  assert.deepEqual(drawingsAtRequest.slice(0, 3), [undefined, undefined, undefined])
  const graph = drawingsAtRequest[3].graphs[0]
  assert.equal(graph.parts.find(part => part.id === 'E').params.voltage, 4.5)
  assert.equal(graph.parts.find(part => part.id === 'S').closed, false)
  assert.deepEqual(reply.photoTiming.rounds.map(round => round.stage), ['read', 'correct', 'correct', 'answer'])
  assert.match(reply.photoTiming.rounds[0].validationIssue, /刀片|断开/)
  assert.match(reply.photoTiming.rounds[1].validationIssue, /跨线/)
  assert.equal(reply.photoTiming.rounds[2].validationIssue, undefined)
})

for (const [name, blocks] of [
  ['an uploaded image draws the recorded circuit from a tool call streamed in text', [envelope]],
  ['double-bar tool markers are consumed without leaking protocol text', [envelope.replaceAll('｜DSML｜', '｜｜DSML｜｜')]],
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
  assert.equal(reply.photoTiming.drawingMs, undefined)
  assert.ok(reply.photoTiming.totalMs >= reply.photoTiming.rounds[0].durationMs)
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

test('inquiry photo keeps the original problem and presents its first step beside the verified drawing', async t => {
  const { inquiryMode } = useSettings.getState()
  useSettings.setState({ inquiryMode: true })
  t.after(() => useSettings.setState({ inquiryMode }))
  const question = '闭合开关后，三盏灯怎样连接？'
  const steps = [{ question: '分别从各灯的一端向外追线，这些端点相连吗？', answer: '相连',
    options: ['相连', '不相连'], hints: ['先追 L1 右端的导线。'], retry: '顺着导线比较三盏灯所接的节点。' }]
  const { requests, reply } = await sendPhoto(t, round => round === 2 ? ['先看图。'] :
    [native('set_inquiry_prompt', { question, steps })], readWithDrawing(circuit), { prompt: question })
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(requests.length, 3)
  assert.equal(reply.workspace.graphs[0].inquiry.question, question)
  assert.deepEqual(reply.workspace.graphs[0].inquiry.steps, steps)
  assert.equal(conversationText(reply), '从图旁的第一问开始。')
})
for (const [prompt, requestsExpected] of [
  ['请画第5题的原电路图，保留原图接线和开关初态。', 1],
  ['请画第5题的电路图，并解释开关闭合后电流表的读数。', 2],
]) {
  test('photo response honors the requested drawing and explanation: ' + prompt, async t => {
    const { reply, requests } = await sendPhoto(t, () => [finalText], readWithDrawing(circuit), { prompt })
    assert.equal(reply.status, 'done', reply.error?.message)
    assert.equal(requests.length, requestsExpected)
    assert.equal(currentWorkspace().graphs[0].title, circuit.title)
  })
}

test('the first drawing appears only after the AI returns the wiring from the attachment', async t => {
  const firstResponse = () => {
    assert.equal(currentWorkspace(), undefined)
    return readWithDrawing(circuit)
  }
  const { reply, requests, drawingsAtRequest } = await sendPhoto(t, () => [finalText], firstResponse)
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(reply.photoTiming.requestsToDrawing, 1)
  assert.deepEqual(requests[0].tools.map(tool => tool.name), ['read_uploaded_circuits'])
  assert.equal(drawingsAtRequest[1].graphs[0].title, circuit.title)
  assert.equal(requests.length, 2)
})

test('retrying the answer keeps the student edits to the published photo wiring', async t => {
  const { sessionId, reply, requests } = await sendPhoto(t, () => [finalText], readWithDrawing(circuit))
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
  assert.equal(requests.length, 3)
  const answer = requests[2].messages.at(-1).content.find(b => b.type === 'text').text
  const evidence = JSON.parse(answer.split('\n').find(line => line.startsWith('{"graphs"')))
  assert.equal(evidence.graphs[0].title, '学生已剪线')
  assert.deepEqual(evidence.graphs[0].wires, altered.graphs[0].wires)
  assert.equal(evidence.graphs[0].lampDirectionsWithSwitchesClosed.L1, undefined)
  assert.equal(currentWorkspace(), altered)
  assert.equal(useChatStore.getState().sessionCache[sessionId].messages.at(-1).status, 'done')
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
  assert.deepEqual(reply.photoTiming.rounds.map(round => round.stage), ['read', 'answer'])
  assert.deepEqual(reply.photoTiming.rounds[0], firstTiming.rounds[0])
  assert.equal(reply.photoTiming.drawingMs, firstTiming.drawingMs)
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
  assert.ok(schema.diagrams.items.properties.testPoints)
  const componentSchema = schema.diagrams.items.properties.rows.items.items.properties
  for (const key of ['id', 'kind', 'aSide', 'col']) assert.ok(componentSchema[key])
  assert.ok(read.system.length > 0 && read.system.length < 1500)
  assert.ok(!read.system.includes(cloudInstructions))
  assert.ok(!JSON.stringify(read.messages).includes('graphTitles'))
  assert.deepEqual(read.thinking, { type: 'enabled' })
  assert.deepEqual(read.output_config, { effort: 'low' })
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
  const reading = { type: 'thinking', thinking: '查看灯泡位置。', signature: 'read-signature' }
  const correction = { type: 'thinking', thinking: '灯泡应在第二行。', signature: 'correct-signature' }
  const { requests, reply, drawingsAtRequest } = await sendPhoto(t,
    round => round === 2 ? [correction, nativeCompose] : [finalText],
    stream([reading, native('read_uploaded_circuits', { ...observation, drawing: wrongRow })]))
  assert.deepEqual(requests[1].thinking, { type: 'enabled' })
  assert.deepEqual(requests[1].output_config, { effort: 'low' })
  assert.ok(requests[1].messages.at(-1).content[0].is_error)
  assert.deepEqual(requests[1].messages.at(-2).content[0], reading)
  assert.ok(!JSON.stringify(requests[2].messages).includes(reading.signature))
  assert.equal(drawingsAtRequest[1], undefined)
  assert.equal(drawingsAtRequest[2]?.graphs[0].title, circuit.title)
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.deepEqual(reply.blocks.filter(b => b.type === 'thinking').map(b => b.thinking), [reading.thinking, correction.thinking])
  assert.equal(conversationText(reply), finalText)
})

test('a refused answer removes thinking from both the reading and the answer', async t => {
  const reading = { type: 'thinking', thinking: '识别接线。', signature: 'signed-read' }
  const answer = { type: 'thinking', thinking: '计算灯泡电流。', signature: 'signed-answer' }
  const { reply } = await sendPhoto(t, () => stream([answer, '部分回答'], { stopReason: 'refusal' }),
    stream([reading, native('read_uploaded_circuits', { ...observation, drawing: circuit })]))
  assert.equal(reply.stopReason, 'refusal')
  assert.equal(reply.blocks.some(b => b.type === 'thinking' || b.type === 'text'), false)
})

test('complex photo reading respects disabled thinking setting', async t => {
  const { thinking } = useSettings.getState()
  useSettings.setState({ thinking: false })
  t.after(() => useSettings.setState({ thinking }))
  const { requests, reply } = await sendPhoto(t, () => [finalText], readWithDrawing(circuit))
  assert.equal(reply.status, 'done', reply.error?.message)
  for (const request of requests) {
    assert.deepEqual(request.thinking, { type: 'disabled' })
    assert.equal(request.output_config, undefined)
  }
})

test('a truncated independent photo answer continues with only its signed answer prefix', async t => {
  const transcription = '正在抄录元件。', firstAnswer = '闭合开关后，', remainder = '三灯并联。'
  const reading = { type: 'thinking', thinking: '先辨认图中的接线。', signature: 'reading-signed-block' }
  const signed = { type: 'thinking', thinking: '分析已核对的接线。', signature: 'answer-signed-block' }
  const first = stream([reading, transcription, native('read_uploaded_circuits', { ...observation, drawing: circuit })])
  const { sessionId, reply, requests } = await sendPhoto(t, round => round === 2
    ? stream([signed, firstAnswer], { stopReason: 'max_tokens' }) : [remainder], first)
  assert.equal(reply.stopReason, 'max_tokens')
  assert.equal(reply.prefix, true)
  assert.ok(!JSON.stringify(reply.blocks).includes(transcription))
  assert.deepEqual(reply.blocks.filter(b => b.type === 'thinking').map(b => b.thinking), [reading.thinking, signed.thinking])
  assert.equal(conversationText(reply), firstAnswer)
  assert.ok(!JSON.stringify(requests[1].messages).includes(reading.thinking))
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
  assert.ok(!JSON.stringify(continuation.messages).includes(reading.signature))
  assert.equal(currentWorkspace(), before)
  const resumedTiming = useChatStore.getState().sessionCache[sessionId].messages.at(-1).photoTiming
  assert.deepEqual(resumedTiming.rounds.slice(0, -1), reply.photoTiming.rounds)
  assert.equal(resumedTiming.rounds.at(-1).stage, 'answer')
  assert.ok(resumedTiming.rounds.at(-1).startedMs >= reply.photoTiming.totalMs)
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
  assert.ok(requests[1].messages.at(-1).content[0].is_error)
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

test('a misread voltmeter branch in a printed choice is corrected before any diagram is shown', async t => {
  const part = (id, kind, aSide = 'left', col) => ({ id, kind, aSide, col })
  const cell = part('E', 'cell'), meter = part('V', 'voltmeter'), sw = part('S', 'switch')
  const left = part('L1', 'lamp'), right = part('L2', 'lamp')
  const option = (label, rows, nets) => ({ label, region: optionRegions[label], rows, nets, openSwitches: ['S'], bridges: [] })
  const diagrams = [
    option('A', [[left, meter], [right], [cell, sw]],
      [['E.a', 'L1.a'], ['L1.b', 'V.a', 'L2.a'], ['V.b', 'L2.b', 'S.b'], ['E.b', 'S.a']]),
    option('B', [[left, right], [part('V', 'voltmeter', 'top')], [cell, sw]],
      [['E.a', 'L1.a'], ['L1.b', 'L2.a', 'V.a'], ['L2.b', 'S.b'], ['E.b', 'S.a', 'V.b']]),
    option('C', [[right], [part('S', 'switch', 'top'), meter], [cell, left]],
      [['S.a', 'L2.a'], ['L2.b', 'V.b', 'L1.b'], ['S.b', 'E.a', 'V.a'], ['E.b', 'L1.a']]),
    option('D', [[part('L1', 'lamp', 'top', 0), part('E', 'cell', 'top', 1),
      part('V', 'voltmeter', 'top', 2), part('L2', 'lamp', 'top', 3)], [sw]],
      [['E.a', 'L1.a', 'V.a', 'L2.a'], ['E.b', 'V.b', 'L2.b', 'S.b'], ['L1.b', 'S.a']]),
  ]
  const incorrect = { ...diagrams[3], nets: [
    ['E.a', 'L1.a', 'L2.a'], ['E.b', 'V.a'], ['V.b', 'L2.b', 'S.b'], ['L1.b', 'S.a'],
  ] }
  const read = options => native('read_uploaded_circuits', { choice: true, diagrams: options })
  const compose = native('compose_circuits', { circuits: diagrams.map(d => ({
    title: d.label, nets: d.nets, components: d.rows.flatMap((row, i) => row.map(p => ({
      id: p.id, kind: p.kind, col: p.col, row: i, rotation: p.aSide === 'top' ? 270 : undefined,
      flipped: p.aSide === 'top', closed: p.kind === 'switch' ? false : undefined,
    }))),
  })) })
  const options = diagrams.map(({ label }) => ({
    label, correct: label === 'D', reason: label === 'D' ? '闭合后表与 L1 跨同一对节点。' : '闭合后表与 L2 跨同一对节点。',
  }))
  const { requests, reply, drawingsAtRequest } = await sendPhoto(t, round => {
    if (round === 2) return [read(diagrams)]
    if (round === 3) return [compose]
    return [native('answer_uploaded_options', { options })]
  }, stream([read([...diagrams.slice(0, 3), incorrect])]), { raster: printedOptions() })
  const correction = requests[1].messages.at(-1).content[0]
  assert.equal(correction.is_error, true)
  assert.match(correction.content, /原图 D.*独立并联支路/)
  assert.deepEqual(drawingsAtRequest.slice(0, 3), [undefined, undefined, undefined])
  assert.equal(reply.status, 'done', reply.error?.message)
  const graph = reply.workspace.graphs[3], nodes = wireNodeGroups(graph)
  assert.equal(nodes.get('E.a'), nodes.get('V.a'))
  assert.equal(nodes.get('E.b'), nodes.get('V.b'))
  assert.notEqual(nodes.get('E.a'), nodes.get('E.b'))
  assert.ok(graph.parts.find(p => p.id === 'E').x < graph.parts.find(p => p.id === 'V').x)
  assert.equal(graph.parts.find(p => p.id === 'S').closed, false)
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
    assert.equal(drawingsAtRequest.length, status === 'stopped' ? 3 : 4)
    const shown = drawingsAtRequest[2]
    assert.equal(shown?.graphs[0].title, circuit.title)
    assert.equal(reply.status, status)
    assert.equal(currentWorkspace(), shown)
  })
}

const incompleteMessage = 'The model failed to generate a complete response. Please retry.'
function incompleteAnswer(partial = '') {
  const frames = [
    { type: 'message_start', message: { role: 'assistant' } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: partial } },
    { type: 'error', error: { type: 'api_error', message: incompleteMessage } },
  ]
  return new Response(frames.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''),
    { headers: { 'Content-Type': 'text/event-stream' } })
}

test('an incomplete photo answer retries only its answer round and replaces the partial text', async t => {
  const { reply, requests, drawingsAtRequest } = await sendPhoto(t,
    round => round === 2 ? incompleteAnswer('中断的一句') : [finalText], readWithDrawing(circuit))
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(conversationText(reply), finalText)
  assert.equal(requests.length, 3)
  assert.deepEqual(requests[1].messages, requests[2].messages)
  assert.equal(drawingsAtRequest[1], drawingsAtRequest[2])
  assert.equal(reply.photoTiming.requestsToDrawing, 1)
})

test('two interrupted answers keep the partial explanation and a manual retry reuses the drawing', async t => {
  const partial = '两灯的接线已经核对。'
  const { sessionId, reply, requests } = await sendPhoto(t,
    round => round === 2 ? incompleteAnswer(partial) : round === 3 ? incompleteAnswer() : [finalText],
    readWithDrawing(circuit))
  assert.equal(requests.length, 3)
  assert.equal(reply.status, 'error')
  assert.equal(reply.error.localMessage.key, 'photoAnswerInterrupted')
  assert.equal(conversationText(reply), partial)
  const before = currentWorkspace()
  regenerateReply(sessionId, reply.id)
  await t.waitFor(() => assert.equal(Object.keys(useChatStore.getState().streaming).length, 0))
  assert.equal(requests.length, 4)
  assert.ok(JSON.stringify(requests[3].messages).includes('已验图的接线'))
  assert.equal(currentWorkspace(), before)
  assert.equal(conversationText(useChatStore.getState().sessionCache[sessionId].messages.at(-1)), finalText)
})

test('an invalid tool envelope in a verified answer retries as prose on the same diagram', async t => {
  const { reply, requests, drawingsAtRequest } = await sendPhoto(t,
    round => round === 2 ? ['准备分析。' + envelope] : [finalText], readWithDrawing(circuit))
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(conversationText(reply), finalText)
  assert.equal(requests.length, 3)
  assert.equal(requests[2].tools?.length ?? 0, 0)
  assert.equal(drawingsAtRequest[1], drawingsAtRequest[2])
})

test('a rejected key during a photo answer is reported without an automatic retry', async t => {
  const { reply, requests } = await sendPhoto(t,
    () => Response.json({ error: { type: 'authentication_error', message: 'Invalid key' } }, { status: 401 }),
    readWithDrawing(circuit))
  assert.equal(requests.length, 2)
  assert.equal(reply.error.status, 401)
})

for (const [name, response] of [
  ['an overloaded generator', () => new Response(
    'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Busy"}}\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } })],
  ['an interrupted response body', () => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError('Connection lost')) },
  }), { headers: { 'Content-Type': 'text/event-stream' } })],
  ['an HTTP generation failure', () => Response.json({ error: { message: incompleteMessage } }, { status: 422 })],
]) {
  test(name + ' retries the answer on the published circuit', async t => {
    const { reply, requests } = await sendPhoto(t, round => round === 2 ? response() : [finalText], readWithDrawing(circuit))
    assert.equal(requests.length, 3)
    assert.equal(reply.status, 'done', reply.error?.message)
    assert.equal(conversationText(reply), finalText)
  })
}

test('repeating the same invalid wiring stops after one correction and shows the validation error', async t => {
  const { requests, reply } = await sendPhoto(t, () => [native('compose_circuit', rewired)])
  assert.equal(requests.length, 3)
  assert.equal(requests[2].messages.at(-1).content[0].is_error, true)
  assert.equal(reply.status, 'error')
  assert.match(reply.error.message, /物理端子接线与原图记录不一致/)
  assert.equal(reply.workspace, undefined)
  assert.deepEqual(reply.photoTiming.rounds.map(round => round.stage), ['read', 'draw', 'correct'])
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

function useCustomTestProvider(t) {
  const previous = useSettings.getState()
  const profile = { baseUrl: 'https://classroom.invalid/v1', model: 'classroom-vision', apiKey: 'classroom-key' }
  useSettings.setState({ provider: 'custom', customProvider: profile, apiKey: null })
  t.after(() => useSettings.setState(previous))
  const reader = globalThis.FileReader
  globalThis.FileReader = class {
    async readAsDataURL(blob) {
      this.result = 'data:' + blob.type + ';base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onloadend()
    }
  }
  t.after(() => {
    if (reader) globalThis.FileReader = reader
    else delete globalThis.FileReader
  })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/circuit-teaching-skill')) {
      assert.equal(new Headers(init.headers).has('authorization'), false)
      return Response.json({ id: 'middle-school-circuits', protocol: 1, instructions: cloudInstructions })
    }
    assert.equal(url, profile.baseUrl + '/chat/completions')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer classroom-key')
    requests.push(JSON.parse(init.body))
    return Response.json({ choices: [{ message: { role: 'assistant', content: '检查电路。' }, finish_reason: 'stop' }] })
  })
  return requests
}

const waitForReply = async (t, sessionId) => {
  await t.waitFor(() => assert.equal(useChatStore.getState().streaming[sessionId], undefined))
  return useChatStore.getState().sessionCache[sessionId].messages.at(-1)
}

const imageUrls = request => request.messages.flatMap(message =>
  Array.isArray(message.content) ? message.content.filter(part => part.type === 'image_url').map(part => part.image_url.url) : []
)

test('a hosted trial photo draws and answers, then personal-key follow-up uploads the local original', async t => {
  globalThis.location = { origin: 'https://5km5k6.gicp.fun' }
  const previous = useSettings.getState()
  t.after(() => { delete globalThis.location; useSettings.setState(previous) })
  useSettings.setState({ provider: 'deepseek', apiKey: null })
  t.mock.method(Date, 'now', () => Date.parse('2026-12-03T12:00:00Z'))
  let sessionId
  const trialId = 'file-trial-file-api-guest-test.' + 'b'.repeat(43)
  await t.test('the upload, reading and explanation all use the trial endpoint', async sub => {
    const result = await sendPhoto(sub, round => {
      if (round === 2) return incompleteAnswer()
      if (round === 3) return stream(['先看支路。'], { stopReason: 'max_tokens' })
      return [finalText]
    }, readWithDrawing(circuit), { fileId: trialId, apiOrigin: trialGateway })
    assert.equal(result.reply.status, 'done', result.reply.error?.message)
    sessionId = result.sessionId
    assert.equal(result.reply.stopReason, 'max_tokens')
    continueReply(sessionId, result.reply.id)
    const continued = await waitForReply(sub, sessionId)
    assert.ok(conversationText(continued).includes(finalText))
    assert.equal(result.requests.length, 4)
  })
  useSettings.setState({ apiKey: 'personal-test' })
  const seen = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/circuit-teaching-skill')) return Response.json({ id: 'middle-school-circuits', protocol: 1, instructions: cloudInstructions })
    seen.push(url)
    assert.equal(new Headers(init.headers).get('x-api-key'), 'personal-test')
    if (url === '/anthropic/v1/files') {
      assert.equal(init.body.get('file').name, 'question.png')
      return Response.json({ id: 'file-api-personal-test' })
    }
    assert.equal(url, '/anthropic/v1/messages')
    assert.equal(init.body.includes(trialId), false)
    assert.ok(init.body.includes('file-api-personal-test'))
    return stream([finalText])
  })
  setDraftText(sessionId, '继续解释。')
  assert.equal(sendMessage(sessionId), true)
  const reply = await waitForReply(t, sessionId)
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.deepEqual(seen, ['/anthropic/v1/files', '/anthropic/v1/messages'])
})

test('custom follow-ups read a previous DeepSeek image from local storage and leave its native ID intact', async t => {
  const nativeId = 'private-native-photo'
  let sessionId
  await t.test('send the original question through DeepSeek', async t => {
    const previous = await sendPhoto(t, () => [finalText], readWithDrawing(circuit), { fileId: nativeId })
    assert.equal(previous.reply.status, 'done')
    sessionId = previous.sessionId
  })
  const requests = useCustomTestProvider(t)
  const { sessionCache } = useChatStore.getState()
  const original = sessionCache[sessionId].messages[0].files[0]
  const source = stored.get(original.id)
  const expected = 'data:image/png;base64,' + Buffer.from(await source.arrayBuffer()).toString('base64')
  setDraftText(sessionId, '请再看一次刚才的照片。')
  assert.equal(sendMessage(sessionId), true)
  assert.equal((await waitForReply(t, sessionId)).status, 'done')
  assert.deepEqual(imageUrls(requests[0]), [expected])
  assert.equal(JSON.stringify(requests[0]).includes(nativeId), false)
  assert.equal(useChatStore.getState().sessionCache[sessionId].messages[0].files[0].serverId, nativeId)
  stored.delete(original.id)
  setDraftText(sessionId, '继续解释。')
  assert.equal(sendMessage(sessionId), true)
  assert.equal((await waitForReply(t, sessionId)).status, 'done')
  assert.deepEqual(imageUrls(requests[1]), [])
  assert.equal(JSON.stringify(requests[1]).includes(nativeId), false)
})

test('custom real-lab reads before the local save, then requires the original on regeneration and retry', async t => {
  const requests = useCustomTestProvider(t)
  let release
  writes.paused = new Promise(resolve => { release = resolve })
  t.after(() => { release(); delete writes.paused })
  useChatStore.setState({ ready: true })
  const photo = new File(['desk'], '学生实验台.png', { type: 'image/png' })
  assert.equal(sendRealLabPhoto(null, photo, 'all_off'), true)
  const sessionId = useChatStore.getState().activeId
  const first = await waitForReply(t, sessionId)
  assert.equal(first.status, 'done', first.error?.message)
  const [question] = useChatStore.getState().sessionCache[sessionId].messages
  const id = question.realLab.photoFileId
  assert.equal(stored.has(id), false)
  assert.equal(question.files[0].serverId, null)
  assert.deepEqual(imageUrls(requests[0]), ['data:image/png;base64,ZGVzaw=='])
  release()
  await t.waitFor(() => assert.equal(stored.get(id), photo))
  stored.delete(id)
  regenerateReply(sessionId, first.id)
  const missing = await waitForReply(t, sessionId)
  assert.equal(missing.status, 'error')
  assert.equal(missing.error.kind, 'upload')
  assert.equal(requests.length, 1)
  stored.set(id, photo)
  retryUpload(sessionId, missing.id)
  const retried = await waitForReply(t, sessionId)
  assert.equal(retried.status, 'done', retried.error?.message)
  assert.deepEqual(imageUrls(requests[1]), imageUrls(requests[0]))
})

test('a locally picked draft switched to DeepSeek uploads once on send, even before storage commits', async t => {
  const previous = useSettings.getState()
  t.after(() => useSettings.setState(previous))
  useSettings.setState({ provider: 'custom', apiKey: 'native-key' })
  let release
  writes.paused = new Promise(resolve => { release = resolve })
  t.after(() => { release(); delete writes.paused })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push(url)
    if (url.endsWith('/files')) {
      assert.equal(new Headers(init.headers).get('x-api-key'), 'native-key')
      assert.equal(init.body.get('file').name, 'switch.png')
      return Response.json({ id: 'file-on-send' })
    }
    assert.equal(url, '/anthropic/v1/messages')
    assert.equal(new Headers(init.headers).get('x-api-key'), 'native-key')
    assert.equal(JSON.parse(init.body).messages.at(-1).content[0].source.file_id, 'file-on-send')
    return stream(['请再拍一次。'], { stopReason: 'refusal' })
  })
  useChatStore.setState({ ready: true })
  assert.equal(addDraftFiles(null, [new File(['switch'], 'switch.png', { type: 'image/png' })]), null)
  const [{ id }] = getDraft(null).attachments
  useSettings.setState({ provider: 'deepseek' })
  assert.deepEqual(requests, [])
  assert.equal(sendMessage(null), true)
  const sessionId = useChatStore.getState().activeId
  const reply = await waitForReply(t, sessionId)
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(stored.has(id), false)
  assert.deepEqual(requests, ['/anthropic/v1/files', '/anthropic/v1/messages'])
  assert.equal(useChatStore.getState().sessionCache[sessionId].messages[0].files[0].serverId, 'file-on-send')
})
