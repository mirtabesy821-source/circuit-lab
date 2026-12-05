import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'

const sourceRoot = new URL('../src/', import.meta.url).href
globalThis.__API_ORIGIN__ = ''
const resolver = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(sourceRoot) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url === sourceRoot + 'services/chat/db.ts') {
      return { format: 'module', shortCircuit: true, source:
        "export * from './db.ts?original'; export async function saveSession() {}" }
    }
    if (url === sourceRoot + 'services/api/client.ts') {
      const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' })
      return { format: 'module', shortCircuit: true, source }
    }
    return next(url, context)
  },
})

const { readMessageEvent } = await import('../src/services/api/parseEvent.ts')
const { useSettings } = await import('../src/services/settings.ts')
const { applyEdits, emptyWorkspace, isAuxiliaryWire } = await import('../src/features/experiment/editorGraph.ts')
const { voiceCanvasAction } = await import('../src/features/experiment/voiceCanvasAction.ts')
const { inspectCircuit, wireNodeGroups } = await import('../src/features/experiment/inspectCircuit.ts')
const { routeCircuit } = await import('../src/features/experiment/wireRoute.ts')
const { composeCircuit, executeCircuitTool, getCircuitClientTools } =
  await import('../src/features/experiment/circuitTools.ts')
const { generateSchematicVariants } =
  await import('../src/features/experiment/schematicVariants.ts')
const { UploadedCircuits } = await import('../src/features/experiment/uploadedCircuits.ts')
const { newChat, saveCanvasEdit, sendConversationTurn, sendInquiryMessage, sendMessage, sendVoiceCommand, useChatStore } = await import('../src/services/chat/store.ts')
const { setDraftText, useDrafts } = await import('../src/services/chat/drafts.ts')
const { useUploads } = await import('../src/services/attachments.ts')
const { applyToolWorkspace, completeCanvasReply, conversationText, getSessionCanvas } =
  await import('../src/features/experiment/sessionCanvas.ts')
resolver.deregister()
delete globalThis.__API_ORIGIN__

const dividerSpec = {
  title: '负载跨 P、B',
  components: [
    { kind: 'cell', id: 'E', params: { voltage: 6 } },
    { kind: 'rheostat', id: 'Rp', setting: 50, params: { maxResistance: 20 } },
    { kind: 'resistor', id: 'RL', params: { resistance: 10 } },
  ],
  nets: [['E.a', 'Rp.fixedA'], ['E.b', 'Rp.fixedB', 'RL.b'], ['Rp.wiper', 'RL.a']],
}

function mockChatService(t, respond) {
  const chat = useChatStore.getState()
  const drafts = useDrafts.getState()
  const settings = useSettings.getState()
  globalThis.document = { visibilityState: 'hidden' }
  globalThis.cancelAnimationFrame = () => {}
  t.after(() => {
    delete globalThis.document
    delete globalThis.cancelAnimationFrame
    useSettings.setState(settings)
    useDrafts.setState(drafts)
    useChatStore.setState(chat)
  })
  useSettings.setState({ provider: 'deepseek', apiKey: 'test-key', inquiryMode: false })
  useChatStore.setState({ ready: true, activeId: null })
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/circuit-teaching-skill')) {
      return Response.json({ id: 'middle-school-circuits', protocol: 1, instructions: '按要求改图。' })
    }
    assert.ok(url.endsWith('/messages') || url.endsWith('/chat/completions'), url)
    return respond(JSON.parse(init.body), init.signal)
  })
}

function chatResponse(blocks, stopReason = 'end_turn', complete = true) {
  const events = blocks.flatMap((content_block, index) => [
    { type: 'content_block_start', index, content_block },
    { type: 'content_block_stop', index },
  ])
  events.push({ type: 'message_delta', delta: { stop_reason: stopReason } })
  if (complete) events.push({ type: 'message_stop' })
  return new Response(events.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''),
    { headers: { 'Content-Type': 'text/event-stream' } })
}

function mockVoiceEdit(t, toolInputs) {
  let round = 0
  mockChatService(t, body => {
    assert.doesNotMatch(body.system, /网页语音对话/)
    const input = toolInputs[round++]
    const block = input
      ? { type: 'tool_use', id: 'edit-' + round, name: 'edit_circuit', input }
      : { type: 'text', text: '已完成改图。' }
    return chatResponse([block], input ? 'tool_use' : 'end_turn')
  })
}

test('web conversation answers and follows up in the same session without touching the draft', async t => {
  const requests = []
  mockChatService(t, body => {
    requests.push(body.messages)
    return chatResponse([
      { type: 'thinking', thinking: '内部思考', signature: 'test' },
      { type: 'text', text: requests.length === 1 ? '**电流**相等。' : '因为只有一条通路。' },
    ])
  })
  const draft = { text: '留待键盘发送', attachments: [{ id: 'draft-file', file: new File(['x'], '草稿.txt'), isImage: false }] }
  useDrafts.setState({ drafts: new Map([[null, draft]]) })
  const signal = new AbortController().signal
  const first = await sendConversationTurn(null, '串联各处电流如何？', signal)
  assert.equal(first.text, '电流相等。')
  const second = await sendConversationTurn(first.sessionId, '为什么？', signal)
  assert.deepEqual(second, { sessionId: first.sessionId, text: '因为只有一条通路。' })
  const turns = JSON.stringify(requests[1])
  assert.match(turns, /串联各处电流如何/)
  assert.match(turns, /为什么/)
  assert.doesNotMatch(turns, /留待键盘发送|草稿.txt|draft-file/)
  assert.equal(useDrafts.getState().drafts.get(first.sessionId), draft)
})

test('web conversation uses regular drawing tools and speaks the final answer, including command-only clarification', async t => {
  let round = 0
  mockChatService(t, body => {
    assert.match(body.system, /网页语音对话.*1[–—至到-]3 句.*详细.*工具/)
    round++
    if (round === 1) {
      assert.ok(body.tools.some(tool => tool.name === 'open_experiment'))
      return chatResponse([{ type: 'tool_use', id: 'open-1', name: 'open_experiment', input: { circuit: 'two_lamps_series' } }], 'tool_use')
    }
    if (round === 2) return chatResponse([{ type: 'text', text: '画好了。\n\n```json\n{"internal":42}\n```' }])
    return chatResponse([{ type: 'text', text: '```circuit\n{"action":"clarify","question":"你指的是哪盏灯？"}\n```' }])
  })
  const signal = new AbortController().signal
  const turn = await sendConversationTurn(null, '画出两灯串联', signal)
  assert.equal(turn.text, '画好了。')
  const session = useChatStore.getState().sessionCache[turn.sessionId]
  const { workspace } = getSessionCanvas(session, key => key).drawing
  assert.equal(workspace.graphs[0].parts.filter(p => p.kind === 'lamp').length, 2)
  assert.equal(turn.action.kind, 'add')
  assert.equal(turn.action.graphIndex, workspace.active)
  assert.ok(workspace.graphs[workspace.active].parts.some(p => p.id === turn.action.partId))
  const followUp = await sendConversationTurn(turn.sessionId, '改一下这个灯泡', signal)
  assert.equal(followUp.text, '你指的是哪盏灯？')
  assert.equal(followUp.action, undefined)
})

test('web voice reports the committed switch once and keeps the pending draft and attachment during interruption', async t => {
  let round = 0
  const started = Promise.withResolvers()
  mockChatService(t, (body, signal) => {
    assert.doesNotMatch(JSON.stringify(body.messages), /还没发出的笔记|待发题图|pending-image/)
    round++
    if (round === 1) {
      return chatResponse([{ type: 'tool_use', id: 'switch', name: 'edit_circuit', input: {
        edits: [{ op: 'set', id: 'S1', closed: true }],
      } }], 'tool_use')
    }
    if (round === 2) return chatResponse([{ type: 'text', text: 'S1 合上了。' }])
    started.resolve()
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  })
  const graph = applyEdits(emptyWorkspace().graphs[0], [
    { op: 'add', kind: 'switch', id: 'S1', x: 100, y: 100 },
    { op: 'add', kind: 'switch', id: 'S2', x: 200, y: 100 },
  ])
  saveCanvasEdit(null, { active: 1, version: 7, graphs: [graph, graph] })
  const id = useChatStore.getState().activeId
  const draft = { text: '还没发出的笔记', attachments: [{ id: 'pending-image', file: new File(['img'], '待发题图.png'), isImage: true }] }
  useDrafts.setState({ drafts: new Map([[id, draft]]) })
  const answer = await sendConversationTurn(id, '合上 S1', new AbortController().signal)
  const canvas = () => getSessionCanvas(useChatStore.getState().sessionCache[id], key => key).drawing.workspace
  const after = canvas()
  assert.deepEqual(answer.action, { graphIndex: 1, version: after.version, kind: 'set', partId: 'S1' })
  assert.equal(after.version, 8)
  assert.equal(after.graphs[1].parts.find(p => p.id === 'S1').closed, true)
  assert.equal(after.graphs[0].parts.find(p => p.id === 'S1').closed, false)
  assert.equal(useDrafts.getState().drafts.get(id), draft)
  const interrupt = new AbortController()
  const pending = sendConversationTurn(id, '为什么？', interrupt.signal)
  await started.promise
  interrupt.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(canvas(), after)
  const questions = useChatStore.getState().sessionCache[id].messages.filter(m => m.role === 'user')
  assert.deepEqual(questions.map(m => [m.content, m.files]), [['合上 S1', []], ['为什么？', []]])
  assert.equal(useDrafts.getState().drafts.get(id), draft)
})

test('custom web conversation keeps the spoken-answer instruction after its tool call', async t => {
  let round = 0
  mockChatService(t, body => {
    assert.match(body.messages[0].content, /网页语音对话.*1[–—至到-]3 句.*详细.*工具/)
    if (++round === 1) {
      const call = { id: 'custom-draw', type: 'function', function: {
        name: 'open_experiment', arguments: JSON.stringify({ circuit: 'two_lamps_parallel' }),
      } }
      return Response.json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }] })
    }
    assert.ok(body.messages.some(message => message.role === 'tool' && message.tool_call_id === 'custom-draw'))
    return Response.json({ choices: [{ message: { role: 'assistant', content: '两盏灯已经并联。' }, finish_reason: 'stop' }] })
  })
  useSettings.setState({ provider: 'custom', customProvider: { baseUrl: 'https://gateway.example/v1', model: 'school-model', apiKey: 'test' } })
  const answer = await sendConversationTurn(null, '把两盏灯并联', new AbortController().signal)
  assert.equal(answer.text, '两盏灯已经并联。')
  assert.equal(round, 2)
})

test('a final clarification discards staged voice edits without triggering a character action', async t => {
  let first = true
  mockChatService(t, body => {
    assert.match(body.system, /多个可能目标时先追问/)
    if (first) {
      first = false
      return chatResponse([{ type: 'tool_use', id: 'guess', name: 'edit_circuit', input: {
        edits: [{ op: 'set', id: 'S1', closed: true }],
      } }], 'tool_use')
    }
    return chatResponse([{ type: 'text', text: '```circuit\n{"action":"clarify","question":"你指 S1 还是 S2？"}\n```' }])
  })
  const graph = applyEdits(emptyWorkspace().graphs[0], [
    { op: 'add', kind: 'switch', id: 'S1', x: 100, y: 100 },
    { op: 'add', kind: 'switch', id: 'S2', x: 200, y: 100 },
  ])
  const before = { active: 0, version: 4, graphs: [graph] }
  saveCanvasEdit(null, before)
  const id = useChatStore.getState().activeId
  const answer = await sendConversationTurn(id, '合上开关', new AbortController().signal)
  assert.deepEqual(answer, { sessionId: id, text: '你指 S1 还是 S2？' })
  assert.equal(getSessionCanvas(useChatStore.getState().sessionCache[id], key => key).drawing.workspace, before)
})

test('character wire and removal feedback uses live endpoints and ignores stale highlights', () => {
  const graph = applyEdits(emptyWorkspace().graphs[0], [
    { op: 'add', kind: 'lamp', id: 'L1', x: 100, y: 100 },
    { op: 'add', kind: 'switch', id: 'S1', x: 200, y: 100 },
  ])
  const before = { active: 0, version: 4, graphs: [graph] }
  const wired = applyEdits(graph, [{ op: 'connect', from: 'L1.b', to: 'S1.a' }])
  const after = { active: 0, version: 5, graphs: [wired] }
  assert.deepEqual(voiceCanvasAction(before, after), { kind: 'wire', graphIndex: 0, version: 5, partId: 'L1' })
  assert.equal(voiceCanvasAction(after, { ...after, version: 6, graphs: [{ ...wired, wires: [['S1.a', 'L1.b']] }] }), undefined)
  const removed = applyEdits(wired, [{ op: 'remove', id: 'L1' }])
  assert.deepEqual(voiceCanvasAction(after, { ...after, version: 6, graphs: [removed] }), { kind: 'remove', graphIndex: 0, version: 6 })
  assert.equal(voiceCanvasAction({ active: 0, version: 7, graphs: [wired, graph] },
    { active: 1, version: 8, graphs: [removed, graph] }), undefined)
})

test('a manual edit arriving at voice completion cannot become the reported mascot target', async t => {
  let first = true
  mockChatService(t, () => {
    if (first) {
      first = false
      return chatResponse([{ type: 'tool_use', id: 'add', name: 'edit_circuit', input: {
        edits: [{ op: 'add', kind: 'switch', id: 'S1', x: 100, y: 100 }],
      } }], 'tool_use')
    }
    return chatResponse([{ type: 'text', text: '开关已添加。' }])
  })
  const unsubscribe = useChatStore.subscribe((state, previous) => {
    const id = state.activeId
    if (!id || !previous.streaming[id] || state.streaming[id]) return
    const { workspace } = getSessionCanvas(state.sessionCache[id], key => key).drawing
    const graph = applyEdits(workspace.graphs[0], [
      { op: 'remove', id: 'S1' }, { op: 'add', kind: 'lamp', id: 'L2', x: 200, y: 100 },
    ])
    saveCanvasEdit(id, { ...workspace, version: workspace.version + 1, graphs: [graph] }, workspace)
  })
  t.after(unsubscribe)
  const answer = await sendConversationTurn(null, '添加 S1', new AbortController().signal)
  assert.equal(answer.action, undefined)
  const { drawing } = getSessionCanvas(useChatStore.getState().sessionCache[answer.sessionId], key => key)
  assert.deepEqual(drawing.workspace.graphs[0].parts.map(p => p.id), ['L2'])
})

test('web conversation gives a natural description for a circuit-only answer', async t => {
  mockChatService(t, () => chatResponse([{ type: 'text', text: '```circuit\n{"action":"open_experiment","circuit":"two_lamps_series","switchPosition":"main"}\n```' }]))
  const turn = await sendConversationTurn(null, '打开串联电路', new AbortController().signal)
  assert.match(turn.text, /L1|灯|串联/)
  assert.doesNotMatch(turn.text, /[{}`]|open_experiment/)
})

for (const stop of ['cancel', 'change session']) {
  test('web conversation stops without applying a pending tool on ' + stop, async t => {
    let started
    const waiting = new Promise(resolve => { started = resolve })
    let count = 0
    mockChatService(t, (_, signal) => {
      if (++count === 1) {
        return chatResponse([{ type: 'tool_use', id: 'open', name: 'open_experiment', input: { circuit: 'two_lamps_series' } }], 'tool_use')
      }
      started()
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    })
    const controller = new AbortController()
    const pending = sendConversationTurn(null, '打开串联电路', controller.signal)
    const id = useChatStore.getState().activeId
    await waiting
    await assert.rejects(sendConversationTurn(id, '同时插入的问题', new AbortController().signal), /生成回复/)
    if (stop === 'cancel') controller.abort()
    else newChat()
    await assert.rejects(pending, { name: 'AbortError' })
    const session = useChatStore.getState().sessionCache[id]
    assert.equal(session.messages.length, 2)
    assert.equal(session.messages.at(-1).status, 'stopped')
    assert.equal(getSessionCanvas(session, key => key).drawing, undefined)
  })
}

test('web conversation never speaks or applies an interrupted command', async t => {
  mockChatService(t, () => chatResponse([{ type: 'text', text: '```circuit\n{"action":"open_experiment","circuit":"two_lamps_series","switchPosition":"main"}\n```' }], 'end_turn', false))
  await assert.rejects(sendConversationTurn(null, '打开串联电路', new AbortController().signal))
  const { activeId, sessionCache } = useChatStore.getState()
  assert.equal(sessionCache[activeId].messages.at(-1).status, 'error')
  assert.equal(getSessionCanvas(sessionCache[activeId], key => key).drawing, undefined)
})

test('web conversation rejects an incomplete tool round without publishing its workspace', async t => {
  let round = 0
  mockChatService(t, () => ++round === 1
    ? chatResponse([{ type: 'tool_use', id: 'open', name: 'open_experiment', input: { circuit: 'two_lamps_series' } }], 'tool_use')
    : chatResponse([{ type: 'text', text: '答案尚未结束' }], 'max_tokens'))
  await assert.rejects(sendConversationTurn(null, '画两盏灯', new AbortController().signal), /不完整/)
  const { activeId, sessionCache } = useChatStore.getState()
  assert.equal(getSessionCanvas(sessionCache[activeId], key => key).drawing, undefined)
})

test('USB voice preserves the draft and its attachments when creating the first canvas session', async t => {
  mockVoiceEdit(t, [{ edits: [{ op: 'add', kind: 'lamp', id: 'L1', x: 100, y: 100 }] }])
  const attachment = { id: 'pending-file', file: new File(['草图'], '草图.txt'), isImage: false }
  const draft = { text: '稍后发送的文字', attachments: [attachment] }
  useDrafts.setState({ drafts: new Map([[null, draft]]) })
  const { sessionId } = await sendVoiceCommand(null, '添加灯泡', undefined, new AbortController().signal)
  assert.equal(useDrafts.getState().drafts.get(sessionId), draft)
  assert.equal(useDrafts.getState().drafts.has(null), false)
  const [question] = useChatStore.getState().sessionCache[sessionId].messages
  assert.equal(question.content, '【语音改图】添加灯泡')
  assert.deepEqual(question.files, [])
})

function twoVoiceGraphs() {
  const workspace = emptyWorkspace()
  const lamp = applyEdits(workspace.graphs[0], [{ op: 'add', kind: 'lamp', id: 'L1', x: 100, y: 100 }])
  const other = applyEdits(lamp, [{ op: 'set', id: 'L1', closed: false }])
  return { ...workspace, graphs: [lamp, other] }
}

test('USB voice edits only the active graph and can undo without changing sibling highlights', async t => {
  mockVoiceEdit(t, [{ edits: [{ op: 'set', id: 'L1', closed: false }] }])
  const workspace = twoVoiceGraphs()
  assert.deepEqual(workspace.graphs[1].changes.parts, ['L1'])
  setDraftText(null, '保留手工建图的草稿')
  saveCanvasEdit(null, workspace)
  const id = useChatStore.getState().activeId
  assert.equal(useDrafts.getState().drafts.get(id).text, '保留手工建图的草稿')
  const { before, after } = await sendVoiceCommand(id, '取下 L1', workspace, new AbortController().signal)
  assert.equal(before, workspace)
  assert.equal(after.graphs[0].parts[0].closed, false)
  assert.deepEqual(after.graphs[0].changes.parts, ['L1'])
  assert.equal(after.graphs[1], before.graphs[1])
  saveCanvasEdit(id, { ...before, version: after.version + 1 }, after)
  const restored = getSessionCanvas(useChatStore.getState().sessionCache[id], key => key).drawing.workspace
  assert.deepEqual(restored.graphs, before.graphs)
  assert.equal(useDrafts.getState().drafts.get(id).text, '保留手工建图的草稿')
})

test('USB voice rejects a transaction that also edits a different graph', async t => {
  mockVoiceEdit(t, [
    { graphIndex: 1, edits: [{ op: 'set', id: 'L1', closed: true }] },
    { graphIndex: 0, edits: [{ op: 'set', id: 'L1', closed: false }] },
  ])
  const workspace = twoVoiceGraphs()
  saveCanvasEdit(null, workspace)
  const id = useChatStore.getState().activeId
  await assert.rejects(sendVoiceCommand(id, '取下本图的 L1', workspace, new AbortController().signal))
  const session = useChatStore.getState().sessionCache[id]
  assert.match(session.messages.at(-1).error.message, /只能修改当前电路/)
  const current = getSessionCanvas(session, key => key).drawing.workspace
  assert.equal(current, workspace)
})

test('terminal groups draw the loaded three-terminal divider through the chat tool', () => {
  const drawn = executeCircuitTool('compose_circuit', dividerSpec, emptyWorkspace())
  assert.equal(drawn.isError, false, drawn.output)
  const graph = drawn.workspace.graphs[0]
  assert.equal(inspectCircuit(graph).metrics.get('RL').voltage, 2)
  assert.equal(JSON.parse(drawn.output).layoutQuality.crowded, false)
  for (const invalid of ['Rp.missing', 'Rp.a']) {
    const bad = executeCircuitTool('compose_circuit', {
      ...dividerSpec, nets: [...dividerSpec.nets, [invalid, 'RL.a']],
    }, drawn.workspace)
    assert.equal(bad.isError, true)
    assert.equal(bad.workspace, drawn.workspace)
    assert.ok(bad.output.includes(invalid), bad.output)
  }
})

test('thinking mode defaults to enabled when localStorage has not disabled it', () => {
  assert.equal(useSettings.getState().thinking, true)
})

test('an inquiry without a key keeps the previous draft and stays offline', (t) => {
  const chat = useChatStore.getState()
  const drafts = useDrafts.getState()
  const { apiKey } = useSettings.getState()
  t.after(() => {
    useSettings.setState({ apiKey })
    useDrafts.setState(drafts)
    useChatStore.setState(chat)
  })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.error())
  useSettings.setState({ apiKey: null })
  useChatStore.setState({ ready: true })
  useDrafts.setState({ drafts: new Map([[null, { text: '已有预测', attachments: [] }]]) })
  assert.equal(sendInquiryMessage(null, '  电流会改变吗？  '), false)
  assert.equal(useDrafts.getState().drafts.get(null).text, '已有预测\n电流会改变吗？')
  assert.equal(useChatStore.getState().activeId, chat.activeId)
  assert.equal(useChatStore.getState().sessions, chat.sessions)
  assert.equal(fetch.mock.callCount(), 0)
})

test('sending a preset inquiry leaves the student’s own unsent text in the open session', async (t) => {
  const chat = useChatStore.getState()
  const drafts = useDrafts.getState()
  const { apiKey } = useSettings.getState()
  globalThis.document = { visibilityState: 'hidden' }
  globalThis.cancelAnimationFrame = () => {}
  t.after(() => {
    delete globalThis.document
    delete globalThis.cancelAnimationFrame
    useSettings.setState({ apiKey })
    useDrafts.setState(drafts)
    useChatStore.setState(chat)
  })
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 401 }))
  useSettings.setState({ apiKey: 'test-key' })
  useChatStore.setState({ ready: true, activeId: null })
  useDrafts.setState({ drafts: new Map([[null, { text: '我的下一道题', attachments: [] }]]) })
  assert.equal(sendInquiryMessage(null, '为什么灯不亮？'), true)
  const id = useChatStore.getState().activeId
  await t.waitFor(() => assert.equal(useChatStore.getState().streaming[id], undefined))
  assert.equal(useChatStore.getState().sessionCache[id].messages[0].content, '为什么灯不亮？')
  assert.equal(useDrafts.getState().drafts.get(id)?.text, '我的下一道题')
})

test('switching services during a drawing keeps all tool rounds on their original endpoint', async (t) => {
  const chat = useChatStore.getState()
  const drafts = useDrafts.getState()
  const settings = useSettings.getState()
  globalThis.document = { visibilityState: 'hidden' }
  globalThis.cancelAnimationFrame = () => {}
  t.after(() => {
    delete globalThis.document
    delete globalThis.cancelAnimationFrame
    useSettings.setState(settings)
    useDrafts.setState(drafts)
    useChatStore.setState(chat)
  })
  const profile = { baseUrl: 'https://gateway.example/v1', model: 'school-model', apiKey: 'custom-test' }
  useSettings.setState({ provider: 'custom', customProvider: profile, model: 'deepseek-v4-pro', apiKey: 'deepseek-test' })
  useChatStore.setState({ ready: true, activeId: null })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const headers = new Headers(init.headers)
    if (url.endsWith('/circuit-teaching-skill')) {
      assert.equal(headers.has('authorization') || headers.has('x-api-key'), false)
      return Response.json({ id: 'middle-school-circuits', protocol: 1, instructions: '按题意画图。' })
    }
    const body = JSON.parse(init.body)
    requests.push({ url, headers, body })
    if (requests.length === 1) {
      useSettings.setState({ provider: 'deepseek', customProvider: { ...profile, baseUrl: 'https://other.example', apiKey: 'other-key' } })
      const call = { id: 'draw-1', type: 'function', function: {
        name: 'open_experiment', arguments: JSON.stringify({ circuit: 'two_lamps_parallel' }),
      } }
      return Response.json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }] })
    }
    if (url.endsWith('/anthropic/v1/messages')) return new Response('', { status: 401 })
    return Response.json({ choices: [{ message: { role: 'assistant', content: '两灯并联。' }, finish_reason: 'stop' }] })
  })

  setDraftText(null, '请画两盏灯并联的电路')
  sendMessage(null)
  const id = useChatStore.getState().activeId
  const waitForReply = () => t.waitFor(() => assert.equal(useChatStore.getState().streaming[id], undefined))
  await waitForReply()
  const reply = useChatStore.getState().sessionCache[id].messages.at(-1)
  assert.equal(reply.status, 'done', reply.error?.message)
  assert.equal(reply.model, profile.model)
  assert.ok(reply.workspace.graphs[0].parts.length > 0)
  assert.equal(requests.length, 2)
  for (const { url, headers, body } of requests) {
    assert.equal(url, profile.baseUrl + '/chat/completions')
    assert.equal(headers.get('authorization'), 'Bearer custom-test')
    assert.equal(headers.has('x-api-key'), false)
    assert.equal(body.model, profile.model)
    assert.doesNotMatch(body.messages[0].content, /网页语音对话/)
  }
  assert.ok(requests[1].body.messages.some(m => m.role === 'tool' && m.tool_call_id === 'draw-1'))

  setDraftText(id, '继续')
  sendMessage(id)
  await waitForReply()
  assert.equal(requests.length, 3)
  assert.ok(requests[2].url.endsWith('/anthropic/v1/messages'))
  assert.equal(requests[2].headers.get('x-api-key'), 'deepseek-test')
  assert.equal(requests[2].headers.has('authorization'), false)
  assert.equal(requests[2].body.model, 'deepseek-v4-pro')
  assert.doesNotMatch(requests[2].body.system, /网页语音对话/)
})

test('question checks apply independent slider states and distinguish failure from unavailable readings', () => {
  const cases = [
    { label: '中点带载', checks: [
      { pins: ['RL.a', 'Rp.wiper'], connected: true },
      { pins: ['RL.a', 'Rp.fixedB'], connected: false },
      { id: 'RL', quantity: 'voltage', expected: 2, tolerance: 0.001 },
    ] },
    { label: '滑片调至 B', states: [{ id: 'Rp', setting: 100 }], checks: [
      { id: 'RL', quantity: 'voltage', expected: 0, tolerance: 0.001 },
    ] },
    { label: '错误的空载预测', checks: [{ id: 'RL', quantity: 'voltage', expected: 3 }] },
  ]
  const draw = executeCircuitTool('compose_circuit', { ...dividerSpec, cases }, emptyWorkspace())
  assert.equal(draw.isError, false, draw.output)
  const report = JSON.parse(draw.output).verification
  assert.deepEqual(report.cases.map(row => row.status), ['pass', 'pass', 'fail'])
  assert.equal(report.cases[2].checks[0].actual, 2)
  const check = executeCircuitTool('verify_circuit', { cases }, draw.workspace)
  assert.equal(check.workspace, draw.workspace)
  assert.equal(check.workspace.graphs[0].parts.find(p => p.id === 'Rp').setting, 50)
  assert.deepEqual(JSON.parse(check.output).verification, report)
  const schematic = executeCircuitTool('compose_circuit', {
    title: '变压器', components: [{ id: 'T', kind: 'transformer' }, { id: 'E', kind: 'ac' }],
    nets: [['E.a', 'T.primary1'], ['E.b', 'T.primary2']],
    cases: [{ label: '示意', checks: [{ id: 'T', quantity: 'voltage', expected: 0 }] }],
  }, emptyWorkspace())
  assert.equal(JSON.parse(schematic.output).verification.status, 'unverified')
})

test('a wiper role matches either upper binding post but physical post checks stay exact', () => {
  const outcome = executeCircuitTool('compose_circuit', {
    ...dividerSpec, nets: [...dividerSpec.nets.slice(0, 2), ['Rp.d', 'RL.a']],
    cases: [{ label: '滑片接在 D 柱', checks: [
      { pins: ['RL.a', 'Rp.wiper'], connected: true },
      { pins: ['RL.a', 'Rp.c'], connected: false },
    ] }],
  }, emptyWorkspace())
  assert.equal(JSON.parse(outcome.output).verification.status, 'pass')
  for (const bad of [
    { ...dividerSpec, components: [{ id: 'R', kind: ['resistor'] }] },
    { ...dividerSpec, cases: [{ label: '混用断言', checks: [{ pins: ['E.a', 'RL.a'], connected: true, expected: 99 }] }] },
  ]) assert.equal(executeCircuitTool('compose_circuit', bad, emptyWorkspace()).isError, true)
})

test('multi-graph volt-amp checks tolerate solver precision and report an out-of-range instrument', () => {
  const spec = { title: '理想电流表', branches: [[{ kind: 'ammeter', id: 'A' }, { kind: 'resistor', id: 'R', params: { resistance: 10 } }]],
    trunk: [{ kind: 'cell', id: 'E', params: { voltage: 6 } }], voltmeters: [{ id: 'V', across: 'R' }],
    cases: [{ label: '测电阻', checks: [{ id: 'A', quantity: 'current', expected: 0.6 },
      { id: 'V', ammeter: 'A', quantity: 'meterResistance', expected: 10 }] }],
  }
  const outcome = executeCircuitTool('compose_circuits', { circuits: [
    spec, { ...spec, voltmeters: [{ id: 'V', across: 'R', params: { range: '3' } }] },
  ] }, emptyWorkspace())
  const graphs = JSON.parse(outcome.output).graphs
  assert.deepEqual(graphs.map(g => g.verification.status), ['pass', 'unverified'])
  assert.match(graphs[1].verification.cases[0].checks[1].reason, /超量程/)
})

test('SSE parser preserves client tool_use blocks, input_json_delta and tool_use stop reason', () => {
  const start = readMessageEvent({
    type: 'content_block_start',
    index: 1,
    content_block: { type: 'tool_use', id: 'toolu_01', name: 'compose_circuit', input: {} },
  })
  assert.equal(start?.type, 'content_block_start')
  assert.equal(start?.content_block.type, 'tool_use')

  const delta = readMessageEvent({
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'input_json_delta', partial_json: '{"title":"测流"}' },
  })
  assert.equal(delta?.type, 'content_block_delta')
  assert.equal(delta?.delta.type, 'input_json_delta')

  const stop = readMessageEvent({
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
  })
  assert.equal(stop?.type, 'message_delta')
  assert.equal(stop?.delta.stop_reason, 'tool_use')
})

test('compose_circuit builds clean orthogonal parallel-current circuits for both supply orientations', () => {
  for (const plusSide of ['left', 'right']) {
    const graph = composeCircuit({
      title: '并联测L1支路电流',
      branches: [
        [
          { kind: 'lamp', id: 'L1' },
          { kind: 'ammeter', id: 'A1' },
        ],
        [{ kind: 'lamp', id: 'L2' }],
      ],
      trunk: [
        { kind: 'switch', id: 'S1', closed: false },
        { kind: 'cell', id: 'E', plusSide },
      ],
      currentLabels: [
        { target: 'L1', label: 'I1' },
        { target: 'L2', label: 'I2' },
        { target: 'main', label: 'I' },
      ],
    })
    const routed = routeCircuit(graph.parts, graph.wires, 360)
    assert.equal(routed.crowded, false)
    assert.ok(routed.routes.every((r) => r.points.length === 2 && r.visible === r.full))
    const closed = {
      ...graph,
      parts: graph.parts.map((p) => (p.id === 'S1' ? { ...p, closed: true } : p)),
    }
    const inspected = inspectCircuit(closed)
    assert.deepEqual(inspected.findings, [])
    assert.equal(inspected.meters.get('A1'), '正向偏转')
    assert.ok(inspected.live.has('L1') && inspected.live.has('L2'))
  }
})

test('generated bus junctions keep component identifiers and branch connections distinct', () => {
  const graph = composeCircuit({
    title: '独立接线点',
    branches: [[{ id: 'Jleft0', kind: 'resistor' }], [{ id: 'Jright1', kind: 'resistor' }]],
    trunk: [{ id: 'E', kind: 'cell' }],
  })
  assert.equal(new Set(graph.parts.map(p => p.id)).size, graph.parts.length)
  assert.ok(graph.wires.every(([from, to]) => from !== to))
  const result = inspectCircuit(graph)
  for (const id of ['Jleft0', 'Jright1']) assert.equal(result.metrics.get(id).voltage, 3)
})

test('lamp power measurement fits a compact loop with the voltmeter across the lamp', () => {
  const graph = composeCircuit({
    title: '测量小灯泡的电功率',
    branches: [[{ kind: 'switch', id: 'S', closed: true }, { kind: 'rheostat', id: 'Rp' },
      { kind: 'ammeter', id: 'A' }, { kind: 'lamp', id: 'L' }]],
    trunk: [{ kind: 'cell', id: 'E' }],
    voltmeters: [{ id: 'V', across: 'L' }],
  })
  const { S, E, V, L } = Object.fromEntries(graph.parts.map(p => [p.id, p]))
  const width = Math.max(...graph.parts.map(p => p.x)) + 30
  const height = Math.max(...graph.parts.map(p => p.y)) + 46
  assert.ok(width / height < 1.6, `layout is ${width} by ${height}`)
  assert.equal(S.y, E.y)
  assert.equal(V.x, L.x)
  assert.ok(V.y < L.y)
  const inspection = inspectCircuit(graph)
  assert.deepEqual(inspection.findings, [])
  assert.equal(inspection.meters.get('A'), '正向偏转')
  assert.equal(inspection.meters.get('V'), '有电压')
  const drawing = routeCircuit(graph.parts, graph.wires, height, width)
  assert.equal(drawing.crowded, false)
  assert.ok(drawing.routes.every(route => route.visible === route.full))
})

test('compose_circuit supports rail ammeter, rheostat limiting and external/internal voltmeters without crossings', () => {
  for (const across of ['Rx', ['A', 'Rx'], 'Rp']) {
    const graph = composeCircuit({
      title: '伏安法与变阻器',
      branches: [
        [
          { kind: 'ammeter', id: 'A' },
          { kind: 'resistor', id: 'Rx' },
          { kind: 'rheostat', id: 'Rp', setting: 50, rheostatMode: 'left_fixed' },
        ],
      ],
      trunk: [
        { kind: 'switch', id: 'S', closed: true },
        { kind: 'cell', id: 'E', plusSide: 'left' },
      ],
      voltmeters: [{ id: 'V', across }],
    })
    const routed = routeCircuit(graph.parts, graph.wires, 420)
    assert.equal(routed.crowded, false)
    assert.ok(routed.routes.every((r) => r.visible === r.full))
    const inspected = inspectCircuit(graph)
    assert.deepEqual(inspected.findings, [])
    assert.equal(inspected.meters.get('A'), '正向偏转')
    assert.equal(inspected.meters.get('V'), '有电压')
  }

  const railMetered = composeCircuit({
    title: '干路电流表与反接演示',
    branches: [[{ kind: 'lamp', id: 'L1' }], [{ kind: 'lamp', id: 'L2' }]],
    trunk: [
      { kind: 'switch', id: 'S', closed: true },
      { kind: 'cell', id: 'E', plusSide: 'right' },
    ],
    railMeter: { side: 'left', id: 'A', reversedPolarity: true },
  })
  const railRouted = routeCircuit(railMetered.parts, railMetered.wires, 420)
  assert.equal(railRouted.crowded, false)
  const railInspected = inspectCircuit(railMetered)
  assert.equal(railInspected.meters.get('A'), '反向偏转')
  assert.ok(railInspected.findings.some((f) => f.id === 'polarity:A'))
})

test('tool loop self-checks reversed polarity, recovers on second call and keeps tool workspace in reply', () => {
  const ws0 = emptyWorkspace()
  const bad = executeCircuitTool(
    'edit_circuit',
    {
      title: '串联测流',
      edits: [
        { op: 'add', kind: 'cell', id: 'E', x: 120, y: 260 },
        { op: 'add', kind: 'switch', id: 'S', x: 280, y: 260 },
        { op: 'add', kind: 'lamp', id: 'L1', x: 140, y: 90 },
        { op: 'add', kind: 'ammeter', id: 'A', x: 300, y: 90 },
        { op: 'connect', from: 'E.a', to: 'L1.a' },
        { op: 'connect', from: 'L1.b', to: 'A.b' },
        { op: 'connect', from: 'A.a', to: 'S.b' },
        { op: 'connect', from: 'S.a', to: 'E.b' },
      ],
    },
    ws0
  )
  assert.equal(bad.isError, false)
  const badReport = JSON.parse(bad.output)
  assert.ok(badReport.whenAllSwitchesClosed.findings.some((f) => f.id === 'polarity:A'))
  assert.match(badReport.reviewHint, /修正/)

  const aWires = badReport.wires.filter((w) => w.includes('A.a') || w.includes('A.b'))
  assert.equal(aWires.length, 2)
  const swapEdits = [
    ...aWires.map(([from, to]) => ({ op: 'disconnect', from, to })),
    ...aWires.map(([from, to]) => ({
      op: 'connect',
      from: from === 'A.a' ? 'A.b' : from === 'A.b' ? 'A.a' : from,
      to: to === 'A.a' ? 'A.b' : to === 'A.b' ? 'A.a' : to,
    })),
  ]
  const fixedFlip = executeCircuitTool('edit_circuit', { edits: swapEdits }, bad.workspace)
  assert.equal(fixedFlip.isError, false)
  const goodReport = JSON.parse(fixedFlip.output)
  assert.deepEqual(goodReport.whenAllSwitchesClosed.findings, [])
  assert.match(goodReport.reviewHint, /自检通过/)

  const errOutcome = executeCircuitTool(
    'edit_circuit',
    { edits: [{ op: 'connect', from: 'L1.z', to: 'E.a' }] },
    fixedFlip.workspace
  )
  assert.equal(errOutcome.isError, true)

  const faultErr = executeCircuitTool(
    'explain_fault',
    { fault: 'missing:X', reason: '无', correction: '无' },
    fixedFlip.workspace
  )
  assert.equal(faultErr.isError, true)

  const reply = completeCanvasReply(
    applyToolWorkspace(
      {
        id: 'r1',
        role: 'assistant',
        createdAt: 1,
        model: 'deepseek-flash',
        prefix: false,
        status: 'done',
        blocks: [
          { type: 'text', text: '先查看电路接法。' },
          { type: 'thinking', thinking: '核对自检通过' },
          { type: 'text', text: '闭合 S 后 L1 发光，电流表正向偏转。' },
        ],
      },
      undefined,
      fixedFlip.workspace,
      false
    ),
    undefined
  )
  const canvas = getSessionCanvas({ messages: [reply] }, (k) => k)
  assert.equal(canvas.drawing?.workspace.graphs[0].parts.find((p) => p.id === 'A')?.id, 'A')
  assert.match(conversationText(reply), /闭合 S 后 L1 发光/)

  // Fallback to preamble text when model already wrote explanation before calling the tool
  const preReply = applyToolWorkspace(
    {
      id: 'r2',
      role: 'assistant',
      createdAt: 2,
      model: 'deepseek-flash',
      prefix: false,
      status: 'done',
      blocks: [
        { type: 'text', text: '已为你按题图搭好并联测流电路。' },
        { type: 'thinking', thinking: '工具已通过' },
      ],
    },
    undefined,
    fixedFlip.workspace,
    false
  )
  assert.equal(conversationText(preReply), '已为你按题图搭好并联测流电路。')
})

test('compose_circuits builds all four quiz diagrams in one workspace and edit_circuit targets graphIndex cleanly', () => {
  const outcome = executeCircuitTool(
    'compose_circuits',
    {
      circuits: [
        {
          title: '选项 A · 串联正常通路',
          branches: [[{ kind: 'lamp', id: 'L1' }, { kind: 'lamp', id: 'L2' }]],
          trunk: [{ kind: 'switch', id: 'S', closed: true }, { kind: 'cell', id: 'E' }],
        },
        {
          title: '选项 B · 并联电路',
          branches: [[{ kind: 'lamp', id: 'L1' }], [{ kind: 'lamp', id: 'L2' }]],
          trunk: [{ kind: 'switch', id: 'S', closed: true }, { kind: 'cell', id: 'E' }],
        },
        {
          title: '选项 C · L1 被短接',
          edits: [
            { op: 'add', id: 'E', kind: 'cell', x: 160, y: 270 },
            { op: 'add', id: 'S', kind: 'switch', x: 300, y: 270 },
            { op: 'add', id: 'L1', kind: 'lamp', x: 160, y: 90 },
            { op: 'add', id: 'L2', kind: 'lamp', x: 300, y: 90 },
            { op: 'set', id: 'S', closed: true },
            { op: 'connect', from: 'E.a', to: 'L1.a' },
            { op: 'connect', from: 'L1.b', to: 'L2.a' },
            { op: 'connect', from: 'L2.b', to: 'S.b' },
            { op: 'connect', from: 'S.a', to: 'E.b' },
            { op: 'connect', from: 'L1.a', to: 'L1.b' },
          ],
        },
        {
          title: '选项 D · 电压表串联断路',
          branches: [[{ kind: 'voltmeter', id: 'V' }, { kind: 'lamp', id: 'L1' }]],
          trunk: [{ kind: 'switch', id: 'S', closed: true }, { kind: 'cell', id: 'E' }],
        },
      ],
    },
    emptyWorkspace()
  )
  assert.equal(outcome.isError, false)
  assert.equal(outcome.workspace.graphs.length, 4)

  const report = JSON.parse(outcome.output)
  assert.equal(report.graphCount, 4)
  assert.equal(report.graphs.length, 4)
  assert.ok(report.graphs[0].initialState.liveParts.includes('L1'))
  assert.ok(report.graphs[1].initialState.liveParts.includes('L2'))
  assert.ok(
    report.graphs[2].initialState.findings.some((f) => f.id === 'bypass:L1'),
    'option C should preserve the bypass fault'
  )
  assert.ok(
    report.graphs[3].initialState.findings.some((f) => f.id === 'meter-series:V'),
    'option D should preserve series voltmeter open fault'
  )

  const edited = executeCircuitTool(
    'edit_circuit',
    {
      graphIndex: 1,
      edits: [{ op: 'set', id: 'L2', closed: false }],
    },
    outcome.workspace
  )
  assert.equal(edited.isError, false)
  assert.equal(edited.workspace.graphs.length, 4)
  assert.equal(edited.workspace.graphs[1].parts.find((p) => p.id === 'L2')?.closed, false)
  assert.equal(edited.workspace.graphs[0].parts.find((p) => p.id === 'L2')?.closed, true)
})

test('edit_circuit with rearrange: false preserves uploaded inline bridge parallel layout and verifies cases', () => {
  const edits = [
    { op: 'add', kind: 'switch', id: 'S', x: 150, y: 85, closed: false },
    { op: 'add', kind: 'cell', id: 'E', x: 310, y: 85 },
    { op: 'add', kind: 'lamp', id: 'L1', x: 110, y: 265 },
    { op: 'add', kind: 'lamp', id: 'L2', x: 240, y: 265 },
    { op: 'add', kind: 'lamp', id: 'L3', x: 370, y: 265 },
    { op: 'add', kind: 'junction', id: 'Jtl', x: 30, y: 85 },
    { op: 'add', kind: 'junction', id: 'Jtr', x: 430, y: 85 },
    { op: 'add', kind: 'junction', id: 'Jul', x: 30, y: 175 },
    { op: 'add', kind: 'junction', id: 'Jur', x: 305, y: 175 },
    { op: 'add', kind: 'junction', id: 'J23', x: 305, y: 265 },
    { op: 'add', kind: 'junction', id: 'Jbl', x: 30, y: 265 },
    { op: 'add', kind: 'junction', id: 'Jbr', x: 430, y: 265 },
    { op: 'add', kind: 'junction', id: 'J12', x: 175, y: 265 },
    { op: 'add', kind: 'junction', id: 'Jdl', x: 175, y: 345 },
    { op: 'add', kind: 'junction', id: 'Jdr', x: 430, y: 345 },
    { op: 'connect', from: 'Jtl.a', to: 'S.a' },
    { op: 'connect', from: 'S.b', to: 'E.a' },
    { op: 'connect', from: 'E.b', to: 'Jtr.a' },
    { op: 'connect', from: 'Jtl.a', to: 'Jul.a' },
    { op: 'connect', from: 'Jul.a', to: 'Jbl.a' },
    { op: 'connect', from: 'Jbl.a', to: 'L1.a' },
    { op: 'connect', from: 'Jul.a', to: 'Jur.a' },
    { op: 'connect', from: 'Jur.a', to: 'J23.a' },
    { op: 'connect', from: 'L1.b', to: 'J12.a' },
    { op: 'connect', from: 'J12.a', to: 'L2.a' },
    { op: 'connect', from: 'L2.b', to: 'J23.a' },
    { op: 'connect', from: 'J23.a', to: 'L3.a' },
    { op: 'connect', from: 'L3.b', to: 'Jbr.a' },
    { op: 'connect', from: 'Jtr.a', to: 'Jbr.a' },
    { op: 'connect', from: 'Jbr.a', to: 'Jdr.a' },
    { op: 'connect', from: 'J12.a', to: 'Jdl.a' },
    { op: 'connect', from: 'Jdl.a', to: 'Jdr.a' },
  ]
  const cases = [
    {
      label: '开关断开初态',
      checks: [
        { id: 'L1', quantity: 'live', expected: false },
        { id: 'L2', quantity: 'live', expected: false },
        { id: 'L3', quantity: 'live', expected: false },
      ],
    },
    {
      label: '闭合总开关三灯并联',
      states: [{ id: 'S', closed: true }],
      checks: [
        { id: 'L1', quantity: 'live', expected: true },
        { id: 'L2', quantity: 'live', expected: true },
        { id: 'L3', quantity: 'live', expected: true },
        { id: 'L1', quantity: 'voltage', expected: 3, tolerance: 0.001 },
        { id: 'L2', quantity: 'voltage', expected: 3, tolerance: 0.001 },
        { id: 'L3', quantity: 'voltage', expected: 3, tolerance: 0.001 },
      ],
    },
  ]

  const drawing = { title: '三灯一字跨线并联', edits, cases }
  const preserved = executeCircuitTool(
    'edit_circuit',
    { ...drawing, rearrange: false },
    emptyWorkspace()
  )
  assert.equal(preserved.isError, false, preserved.output)
  const graph = preserved.workspace.graphs[0]
  assert.equal(graph.changes, undefined)
  const parts = Object.fromEntries(graph.parts.map((p) => [p.id, p]))
  assert.equal(parts.S.closed, false)
  assert.equal(parts.S.y, parts.E.y)
  assert.equal(parts.L1.y, parts.L2.y)
  assert.equal(parts.L2.y, parts.L3.y)
  assert.ok(parts.S.y < parts.L1.y)
  assert.ok(parts.L1.x < parts.L2.x && parts.L2.x < parts.L3.x)

  const report = JSON.parse(preserved.output)
  assert.equal(report.layoutQuality.crowded, false)
  assert.equal(report.layoutQuality.crossingGaps, 0)
  assert.equal(report.verification.status, 'pass')

  const diagram = {
    label: '原图', rows: [['S', 'E'], ['L1', 'L2', 'L3']], openSwitches: ['S'],
    nets: [['S.b', 'E.a'], ['S.a', 'L1.a', 'L2.b', 'L3.a'], ['E.b', 'L1.b', 'L2.a', 'L3.b']],
  }
  const readWithDrawing = drawing => executeCircuitTool('read_uploaded_circuits',
    { choice: false, diagrams: [diagram], drawing }, emptyWorkspace(), { upload: new UploadedCircuits(false) })
  const embedded = readWithDrawing(drawing)
  assert.equal(embedded.isError, false, embedded.output)
  assert.deepEqual(embedded.workspace.graphs[0].parts, graph.parts)
  assert.deepEqual(embedded.workspace.graphs[0].wires, graph.wires)
  assert.deepEqual(JSON.parse(embedded.output).verification, report.verification)
  const untitled = readWithDrawing({ edits, cases })
  assert.equal(untitled.isError, true)
  assert.match(JSON.parse(untitled.output).error, /title/)

  const rearranged = executeCircuitTool(
    'edit_circuit',
    { title: '自动规整对比', edits },
    emptyWorkspace()
  )
  assert.equal(rearranged.isError, false, rearranged.output)
  const layered = Object.fromEntries(rearranged.workspace.graphs[0].parts.map((p) => [p.id, p]))
  assert.equal(new Set([layered.L1.y, layered.L2.y, layered.L3.y]).size, 3)
})

test('compose_circuit with row-ordered components+nets auto-routes zero-crossing upper/lower bridges and surfaces layered variant', () => {
  const cases = [
    {
      label: '初态断开',
      checks: [
        { id: 'L1', quantity: 'live', expected: false },
        { id: 'L2', quantity: 'live', expected: false },
        { id: 'L3', quantity: 'live', expected: false },
      ],
    },
    {
      label: '闭合总开关',
      states: [{ id: 'S', closed: true }],
      checks: [
        { id: 'L1', quantity: 'live', expected: true },
        { id: 'L2', quantity: 'live', expected: true },
        { id: 'L3', quantity: 'live', expected: true },
        { id: 'L1', quantity: 'voltage', expected: 3, tolerance: 0.001 },
        { id: 'L2', quantity: 'voltage', expected: 3, tolerance: 0.001 },
        { id: 'L3', quantity: 'voltage', expected: 3, tolerance: 0.001 },
      ],
    },
  ]

  const specs = [
    {
      title: '手绘三灯并联·正序',
      components: [
        { id: 'S', kind: 'switch', row: 0, closed: false },
        { id: 'E', kind: 'cell', row: 0 },
        { id: 'L1', kind: 'lamp', row: 1 },
        { id: 'L2', kind: 'lamp', row: 1 },
        { id: 'L3', kind: 'lamp', row: 1 },
      ],
      nets: [
        ['S.b', 'E.a'],
        ['S.a', 'L1.a', 'L2.b', 'L3.a'],
        ['E.b', 'L3.b', 'L2.a', 'L1.b'],
      ],
      cases,
    },
    {
      title: '手绘三灯并联·逆序',
      components: [
        { id: 'S', kind: 'switch', row: 0, closed: false },
        { id: 'E', kind: 'cell', row: 0 },
        { id: 'L1', kind: 'lamp', row: 1 },
        { id: 'L2', kind: 'lamp', row: 1 },
        { id: 'L3', kind: 'lamp', row: 1 },
      ],
      nets: [
        ['E.b', 'L1.b', 'L2.a', 'L3.b'],
        ['L3.a', 'L2.b', 'L1.a', 'S.a'],
        ['E.a', 'S.b'],
      ],
      cases,
    },
    {
      title: '手绘三灯并联·电源翻转',
      components: [
        { id: 'S', kind: 'switch', row: 0, closed: false },
        { id: 'E', kind: 'cell', row: 0, flipped: true },
        { id: 'L1', kind: 'lamp', row: 1 },
        { id: 'L2', kind: 'lamp', row: 1 },
        { id: 'L3', kind: 'lamp', row: 1 },
      ],
      nets: [
        ['S.b', 'E.b'],
        ['S.a', 'L1.a', 'L2.b', 'L3.a'],
        ['E.a', 'L3.b', 'L2.a', 'L1.b'],
      ],
      cases,
    },
  ]

  for (const spec of specs) {
    const outcome = executeCircuitTool('compose_circuit', spec, emptyWorkspace())
    assert.equal(outcome.isError, false, outcome.output)
    const report = JSON.parse(outcome.output)
    assert.equal(report.layoutQuality.crowded, false)
    assert.equal(report.layoutQuality.crossingGaps, 0)
    assert.equal(report.verification.status, 'pass')

    const graph = outcome.workspace.graphs[0]
    const parts = Object.fromEntries(graph.parts.map((p) => [p.id, p]))
    assert.equal(parts.S.closed, false)
    assert.equal(parts.S.y, parts.E.y)
    assert.equal(parts.L1.y, parts.L2.y)
    assert.equal(parts.L2.y, parts.L3.y)
    assert.ok(parts.S.y < parts.L1.y)
    assert.ok(parts.L1.x < parts.L2.x && parts.L2.x < parts.L3.x)

    const junctions = graph.parts.filter((p) => p.kind === 'junction')
    assert.ok(junctions.some((j) => j.y > parts.S.y && j.y < parts.L1.y))
    assert.ok(junctions.some((j) => j.y > parts.L1.y))

    const variants = generateSchematicVariants(graph)
    assert.equal(variants[0].label, '原图画法')
    assert.equal(variants[1].id, 'textbook_clean')
    assert.equal(variants[1].label, '标准分层画法')
    const layered = Object.fromEntries(variants[1].graph.parts.map((p) => [p.id, p]))
    assert.equal(new Set([layered.L1.y, layered.L2.y, layered.L3.y]).size, 3)
    assert.ok(layered.S.y > layered.L1.y && layered.S.y > layered.L2.y && layered.S.y > layered.L3.y)
  }
})

test('source bridge sides preserve the original three-lamp bypasses and flipped battery and switch', () => {
  const components = [
    { id: 'E', kind: 'cell', row: 0, flipped: true, params: { voltage: 6 } },
    { id: 'S', kind: 'switch', row: 0, flipped: true, closed: false },
    ...['L1', 'L2', 'L3'].map(id => ({ id, kind: 'lamp', row: 1 })),
  ]
  const nets = [['E.a', 'S.b'], ['E.b', 'L1.a', 'L2.b', 'L3.a'], ['S.a', 'L1.b', 'L2.a', 'L3.b']]
  const upper = { row: 1, pin: 'L1.b', side: 'above' }
  const lower = { row: 1, pin: 'L1.a', side: 'below' }
  const draw = (bridges, groups = nets) => composeCircuit({ title: '三灯', components, nets: groups, bridges })
  function bypasses(graph) {
    const parts = Object.fromEntries(graph.parts.map(p => [p.id, p]))
    const nodes = wireNodeGroups(graph)
    assert.equal(parts.E.flipped, true)
    assert.equal(parts.S.flipped, true)
    assert.equal(parts.S.closed, false)
    return Object.fromEntries(graph.wires.flatMap(([a, b]) => {
      const p = parts[a.split('.')[0]], q = parts[b.split('.')[0]]
      if (p.kind !== 'junction' || q.kind !== 'junction' || p.y !== q.y || p.y === parts.L1.y) return []
      const pin = nodes.get(a) === nodes.get('L1.a') ? 'L1.a' : 'L1.b'
      return [[pin, p.y < parts.L1.y ? 'above' : 'below']]
    }))
  }
  const original = { 'L1.b': 'above', 'L1.a': 'below' }
  assert.deepEqual(bypasses(draw([upper, lower])), original)
  assert.deepEqual(bypasses(draw([upper], [...nets].reverse())), original)
  const mirrored = { 'L1.b': 'below', 'L1.a': 'above' }
  assert.deepEqual(bypasses(draw([{ ...upper, side: 'below' }, { ...lower, side: 'above' }])), mirrored)
  assert.deepEqual(bypasses(draw(undefined)), mirrored)
  for (const invalid of [
    [upper, { ...upper, pin: 'S.a' }], [{ ...upper, row: 0 }], [{ ...upper, pin: 'L9.a' }],
    [{ ...upper, pin: 'E.a' }], [{ ...upper, side: 'left' }], [{ ...upper, row: -1 }], {},
  ]) assert.throws(() => draw(invalid), /跨线/)
  assert.throws(() => draw([upper], [['L1.a', 'L2.a', 'L3.a'], ['L1.b', 'L2.b', 'L3.b']]), /多条跨线/)
})

test('a single source transcription draws all three lamps, oriented symbols and bypasses in the same call', () => {
  const rows = [[{ id: 'E', kind: 'cell', aSide: 'right', params: { voltage: 6 } },
    { id: 'S', kind: 'switch', aSide: 'right' }], ['L1', 'L2', 'L3'].map(id => ({ id, kind: 'lamp' }))]
  const nets = [['E.a', 'S.b'], ['E.b', 'L1.a', 'L2.b', 'L3.a'], ['S.a', 'L1.b', 'L2.a', 'L3.b']]
  const bridges = [{ row: 1, pin: 'L1.b', side: 'above' }, { row: 1, pin: 'L1.a', side: 'below' }]
  const opts = { upload: new UploadedCircuits(false) }
  const diagram = { label: '原图', rows, nets, bridges, openSwitches: ['S'] }
  const read = source => executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [source] }, emptyWorkspace(), opts)
  const invalid = read({ ...diagram, bridges: [{ ...bridges[0], row: 0 }] })
  assert.equal(invalid.isError, true)
  assert.match(invalid.output, /跨线/)
  assert.equal(opts.upload.awaitingRead, true)
  const result = read(diagram)
  assert.equal(result.isError, false, result.output)
  assert.equal(opts.upload.awaitingDrawing, false)
  const { initialState, whenAllSwitchesClosed } = JSON.parse(result.output)
  assert.deepEqual(initialState.openSwitches, ['S'])
  assert.deepEqual(initialState.liveParts.filter(id => id.startsWith('L')), [])
  assert.deepEqual(rows[1].map(p => whenAllSwitchesClosed.readings[p.id].higherPotentialTerminal), ['b', 'a', 'b'])
  assert.ok(rows[1].every(p => whenAllSwitchesClosed.readings[p.id].current === 0 && !whenAllSwitchesClosed.readings[p.id].currentDirection))
  const working = { ...diagram, rows: [rows[0], rows[1].map(lamp => ({ ...lamp, params: { ratedVoltage: 6 } }))] }
  const normal = executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [working] }, emptyWorkspace(), { upload: new UploadedCircuits(false) })
  const readings = JSON.parse(normal.output).whenAllSwitchesClosed.readings
  assert.deepEqual(rows[1].map(p => readings[p.id].currentDirection), ['b→a', 'a→b', 'b→a'])
  const expected = composeCircuit({ title: '原图', components: [
    { id: 'E', kind: 'cell', flipped: true, row: 0, params: { voltage: 6 } },
    { id: 'S', kind: 'switch', flipped: true, row: 0, closed: false },
    ...rows[1].map(p => ({ ...p, row: 1 })),
  ], nets, bridges })
  assert.deepEqual(result.workspace.graphs[0].parts, expected.parts)
  assert.deepEqual(result.workspace.graphs[0].wires, expected.wires)
})

test('an outer return branch follows the lamp columns and preserves the printed source and no-burnout condition', () => {
  const lamp = (id, col, aSide, resistance) => ({ id, kind: 'lamp', col, aSide, excludeBurnout: true, params: { resistance, ratedVoltage: 2.4 } })
  const res = (id, col, resistance, aSide = 'left') => ({ id, kind: 'resistor', col, aSide, params: { resistance } })
  const diagram = {
    label: '断开电阻后的灯泡', rows: [[res('R1', 1, 2)],
      [lamp('A', 0, 'bottom', 2), res('R2', 1, 4, 'top'), lamp('B', 2, 'top', 4)],
      [{ id: 'S', kind: 'switch', col: 0, aSide: 'left' },
       { id: 'E', kind: 'cell', col: 1, aSide: 'left', name: 'E,r', sourceSymbol: 'plates', params: { voltage: 15, internalResistance: 5 } }],
      [res('R3', 1, 20)]],
    nets: [['A.b', 'R1.a'], ['R1.b', 'R2.a', 'B.a'], ['R2.b', 'B.b', 'E.b', 'R3.b'],
      ['A.a', 'S.a', 'R3.a'], ['S.b', 'E.a']], openSwitches: ['S'], bridges: [],
  }
  const result = executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [diagram] }, emptyWorkspace(), { upload: new UploadedCircuits(false) })
  assert.equal(result.isError, false, result.output)
  const graph = result.workspace.graphs[0], parts = new Map(graph.parts.map(p => [p.id, p]))
  const at = (id, level) => graph.parts.find(p => p.kind === 'junction' && p.x === parts.get(id).x && p.y === parts.get(level).y)
  const linked = (a, b) => graph.wires.some(pair => pair.includes(a) && pair.includes(b))
  for (const [id, port] of [['A', 'a'], ['B', 'b']]) {
    const mid = at(id, 'E'), bottom = at(id, 'R3')
    assert.ok(mid && bottom, id + ' needs aligned middle and bottom taps')
    assert.ok(linked(id + '.' + port, mid.id + '.a'))
    assert.ok(linked(mid.id + '.a', bottom.id + '.a'))
    assert.ok(linked(bottom.id + '.a', 'R3.' + port))
  }
  const inner = at('R2', 'E').id + '.a'
  assert.ok(linked('E.b', inner) && linked(inner, at('B', 'E').id + '.a'))
  assert.ok(linked('R2.a', at('R2', 'R1').id + '.a') && linked('R2.b', inner))
  const routed = routeCircuit(graph.parts, graph.wires, 520, 660)
  assert.ok(routed.routes.every(({ points }) =>
    points.every(p => p.x === points[0].x) || points.every(p => p.y === points[0].y)))
  assert.equal(parts.get('E').sourceSymbol, 'plates')
  assert.equal(parts.get('B').excludeBurnout, true)
  const closed = applyEdits(graph, [{ op: 'set', id: 'S', closed: true }])
  const before = inspectCircuit(closed), cut = applyEdits(closed, [{ op: 'remove', id: 'R2' }]), after = inspectCircuit(cut)
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-5, actual + ' vs ' + expected)
  for (const id of ['A', 'B']) near(before.metrics.get(id).voltage, 2.4)
  near(before.metrics.get('A').power + before.metrics.get('B').power, 4.32)
  near(after.metrics.get('A').voltage, 2)
  near(after.metrics.get('B').voltage, 4)
  near(after.metrics.get('A').power + after.metrics.get('B').power, 6)
  assert.equal(inspectCircuit({ ...cut, parts: cut.parts.map(p => ({ ...p, excludeBurnout: undefined })) }).metrics.get('B').operatingState, 'burned')
})

test('paper terminals, internal resistance and a stated branch current ratio survive upload', () => {
  const supply = { id: 'E', kind: 'cell', aSide: 'right', params: { voltage: 12, internalResistance: 2 } }
  const resistor = (id, resistance) => ({ id, kind: 'resistor', params: { resistance } })
  const branch = resistor('Q', 2)
  const diagram = {
    label: '支路电流比', rows: [[supply, resistor('P', 2)],
      [{ id: 'I', kind: 'ammeter', aSide: 'right' }, branch],
      [{ id: 'J', kind: 'ammeter', aSide: 'right' }, resistor('T', 6)]],
    nets: [['E.right', 'P.left'], ['P.right', 'Q.right', 'T.right'],
      ['Q.left', 'I.right'], ['T.left', 'J.right'], ['E.left', 'I.left', 'J.left']],
    openSwitches: [], bridges: [], resistanceRatios: [{ part: 'P', base: 'E', factor: 1 }],
    referenceReadings: [{ meter: 'I', relativeTo: 'J', factor: 2 }],
  }
  const draw = () => executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [diagram] },
    emptyWorkspace(), { upload: new UploadedCircuits(false) })
  assert.match(draw().output, /读数之比/)
  branch.params.resistance = 3
  supply.params.internalResistance = 0
  assert.match(draw().output, /阻值是/)
  supply.params.internalResistance = 2
  const result = draw()
  assert.equal(result.isError, false, result.output)
  const m = inspectCircuit(result.workspace.graphs[0]).metrics
  const ratio = m.get('I').signedCurrent / m.get('J').signedCurrent
  assert.ok(Math.abs(ratio - 2) < 0.001, String(ratio))
})

test('switched readings verify separate copies while both printed blades stay open and wired', () => {
  const sw = id => ({ id, kind: 'switch', aSide: 'left', col: 0 })
  const res = (id, resistance) => ({ id, kind: 'resistor', col: 1, params: { resistance } })
  const q = res('Q', 5)
  const diagram = {
    label: '双支路', region: [0,0,1000,1000], rows: [[sw('U'), res('P', 6)], [sw('W'), q],
      [{ id: 'E', kind: 'cell', aSide: 'right', params: { voltage: 6 } }, { id: 'A', kind: 'ammeter', aSide: 'left' }]],
    nets: [['E.left','U.left','W.left'],['U.right','P.left'],['E.right','A.left'],['A.right','P.right','Q.right']],
    bridges: [], openSwitches: ['U'], resistanceRatios: [],
    referenceReadings: [{ meter: 'A', value: 1, closedSwitches: ['U'] }, { meter: 'A', value: 1.5, closedSwitches: ['U','W'] }],
  }
  const draw = () => {
    const upload = new UploadedCircuits(false)
    upload.checkProblemReadings = true
    upload.openBlades = [{x:100,y:100,axis:'horizontal'},{x:100,y:500,axis:'horizontal'}]
    return executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [diagram] }, emptyWorkspace(), { upload })
  }
  assert.match(draw().output, /未接端子/)
  diagram.nets.push(['W.right','Q.left'])
  assert.match(draw().output, /刀片间隙/)
  diagram.openSwitches.push('W')
  assert.match(draw().output, /1.5 A/)
  q.params.resistance = 12
  const result = draw()
  assert.equal(result.isError, false, result.output)
  const g = result.workspace.graphs[0]
  assert.ok(g.parts.filter(p => p.kind === 'switch').every(p => !p.closed))
  assert.equal(inspectCircuit(g).metrics.get('A').current, 0)
})

test('source operating readings reject default parameters and accept the calculated loaded terminal voltage', () => {
  const upload = new UploadedCircuits(false)
  const cell = { id: 'E', kind: 'cell', aSide: 'left', params: { internalResistance: 5 } }
  const diagram = {
    label: '带内阻的电源', rows: [[{ id: 'V', kind: 'voltmeter' }], [cell],
      ...['R1', 'R2'].map(id => [{ id, kind: 'resistor', params: { resistance: 30 } }])],
    nets: ['a', 'b'].map(pin => ['V', 'E', 'R1', 'R2'].map(id => id + '.' + pin)),
    bridges: [], openSwitches: [], referenceReadings: [{ meter: 'V', value: 30 }],
  }
  const draw = () => executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [diagram] }, emptyWorkspace(), { upload })
  const rejected = draw()
  assert.equal(rejected.isError, true)
  assert.match(rejected.output, /原图读数为 30 V/)
  assert.equal(upload.awaitingRead, true)
  cell.params.voltage = 40
  const accepted = draw()
  assert.equal(accepted.isError, false, accepted.output)
  assert.ok(Math.abs(inspectCircuit(accepted.workspace.graphs[0]).metrics.get('V').voltage - 30) < 1e-6)
})

test('symbolic instrument resistance ratios survive the drawing even without an absolute resistance in the question', () => {
  const upload = new UploadedCircuits(false)
  upload.checkProblemReadings = true
  const resistor = { id: 'R', kind: 'resistor' }
  const diagram = { label: '分流表', rows: [[{ id: 'G', kind: 'galvanometer' }], [resistor]],
    nets: [['R.a', 'G.a'], ['R.b', 'G.b']], openSwitches: [], bridges: [] }
  const draw = () => executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [diagram] }, emptyWorkspace(), { upload })
  assert.match(draw().output, /resistanceRatios/)
  diagram.resistanceRatios = [{ part: 'R', base: 'G', factor: 4 }]
  assert.match(draw().output, /4 倍/)
  resistor.params = { resistance: 40 }
  const result = draw()
  assert.equal(result.isError, false, result.output)
  assert.equal(result.workspace.graphs[0].parts.find(p => p.id === 'R').params.resistance, 40)
})

test('source transcription checks polarities and switch hinges before drawing and preserves them in precise layouts', () => {
  for (const kind of ['cell', 'switch']) {
    const opts = { upload: new UploadedCircuits(false) }
    const run = (name, input) => executeCircuitTool(name, input, emptyWorkspace(), opts)
    const component = { id: 'P', kind }
    const diagram = { label: '图', rows: [[component]], nets: [], bridges: [], openSwitches: [], preciseLayout: true }
    const read = () => run('read_uploaded_circuits', { choice: false, diagrams: [diagram] })
    for (const aSide of [undefined, 'unknown']) {
      component.aSide = aSide
      assert.match(read().output, /aSide/)
      assert.equal(opts.upload.awaitingRead, true)
    }
    component.aSide = 'top'
    assert.equal(read().readOnly, true)
    const spec = { title: '图', components: [{ id: 'P', kind, row: 0, ...(kind === 'switch' && { closed: true }) }], nets: [] }
    assert.match(run('compose_circuit', spec).output, /朝向/)
    assert.equal(opts.upload.awaitingDrawing, true)
    Object.assign(spec.components[0], { flipped: true, rotation: 270 })
    const correct = run('compose_circuit', spec)
    assert.equal(correct.isError, false, correct.output)
  }
  for (const [aSide, flipped, rotation] of [['left', false, undefined], ['right', true, undefined], ['top', true, 270], ['bottom', false, 270]]) {
    const result = executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [{ label: '图',
      rows: [[{ id: 'E', kind: 'cell', aSide }]], nets: [], openSwitches: [], bridges: [],
    }] }, emptyWorkspace(), { upload: new UploadedCircuits(false) })
    assert.equal(result.isError, false, result.output)
    const cell = result.workspace.graphs[0].parts.find(p => p.id === 'E')
    assert.equal(Boolean(cell.flipped), flipped)
    assert.equal(cell.rotation, rotation)
  }
})

test('overlapping same-side bridges keep separate lanes and leave room for adjacent rows', () => {
  const components = [0, 1].flatMap(row => Array.from({ length: 6 }, (_, i) =>
    ({ id: 'R' + row + i, kind: 'resistor', row })))
  const nets = [0, 1].flatMap(row => [0, 1, 2].map(i => ['R' + row + i + '.a', 'R' + row + (i + 3) + '.b']))
  const bridges = nets.map(([pin], index) => ({ row: Math.floor(index / 3), pin, side: index < 3 ? 'below' : 'above' }))
  const graph = composeCircuit({ title: '上下行多根跨线', components, nets, bridges })
  const nodes = wireNodeGroups(graph)
  const tracks = bridges.map(({ pin }) => {
    const ends = graph.parts.filter(p => p.kind === 'junction' && nodes.get(p.id + '.a') === nodes.get(pin))
    assert.equal(ends.length, 2)
    assert.equal(ends[0].y, ends[1].y)
    return ends[0].y
  })
  assert.equal(new Set(tracks).size, 6)
  assert.ok(Math.max(...tracks.slice(0, 3)) < Math.min(...tracks.slice(3)))
  assert.ok(tracks[0] > graph.parts[0].y && tracks[3] < graph.parts[6].y)
})

test('the uploaded three-lamp drawing rejects both a layered redraw and a rewired middle lamp', () => {
  const opts = { upload: new UploadedCircuits(false) }
  const blank = emptyWorkspace()
  const run = (name, input) => executeCircuitTool(name, input, blank, opts)
  const rows = [['S', 'E'], ['L1', 'L2', 'L3']]
  const nets = [['S.b', 'E.a'], ['S.a', 'L1.a', 'L2.b', 'L3.a'], ['E.b', 'L1.b', 'L2.a', 'L3.b']]
  const components = rows.flatMap((ids, row) => ids.map(id => ({
    id, row, kind: id === 'S' ? 'switch' : id === 'E' ? 'cell' : 'lamp',
  })))
  const spec = { title: '学生原图', components, nets }
  assert.deepEqual(getCircuitClientTools(opts).map(t => t.name), ['read_uploaded_circuits'])
  assert.equal(run('compose_circuit', spec).isError, true)
  assert.equal(run('read_uploaded_circuits', { choice: false, diagrams: [{ label: '原图', rows, nets, openSwitches: ['S'] }] }).isError, false)
  const layered = components.map(c => ({ ...c, row: c.id.startsWith('L') ? Number(c.id[1]) - 1 : 3 }))
  assert.match(run('compose_circuit', { ...spec, components: layered }).output, /元件排布与读图记录不符/)
  const rewired = nets.map(group => group.map(pin => pin === 'L2.a' ? 'L2.b' : pin === 'L2.b' ? 'L2.a' : pin))
  assert.match(run('compose_circuit', { ...spec, nets: rewired }).output, /物理端子接线与原图记录不一致/)
  assert.match(run('compose_circuit', { ...spec, components: components.map(p => p.id === 'S' ? { ...p, closed: true } : p) }).output, /开关初态与原图不符/)
  assert.equal(run('edit_circuit', { rearrange: true, edits: [] }).isError, true)
  const good = run('compose_circuit', spec)
  assert.equal(good.isError, false, good.output)
  const report = JSON.parse(good.output)
  assert.deepEqual(report.initialState.openSwitches, ['S'])
  assert.deepEqual(report.whenAllSwitchesClosed.liveParts.filter(id => id.startsWith('L')).sort(), ['L1', 'L2', 'L3'])
  const variants = generateSchematicVariants(good.workspace.graphs[0])
  assert.equal(variants[0].graph, good.workspace.graphs[0])
  assert.ok(variants.some(v => v.id === 'textbook_clean'))
})

test('an uploaded choice question commits all source diagrams and requires a reason for every option', async t => {
  const opts = { upload: new UploadedCircuits(false) }
  const rows = [['E'], ['L1', 'L2']]
  const components = [{ id: 'E', kind: 'cell', row: 0 }, ...rows[1].map(id => ({ id, kind: 'lamp', row: 1 }))]
  const diagrams = [
    { label: 'A', nets: [['E.a', 'L1.a'], ['L1.b', 'L2.a'], ['L2.b', 'E.b']] },
    { label: 'B', nets: [['E.a', 'L1.a', 'L2.a'], ['E.b', 'L1.b', 'L2.b']] },
    { label: 'C', nets: [['E.a', 'L1.a', 'L1.b', 'L2.a'], ['L2.b', 'E.b']] },
    { label: 'D', nets: [['E.a', 'L1.a'], ['L1.b', 'L2.a']] },
  ].map(d => ({ ...d, rows }))
  const circuits = diagrams.map(({ label: title, nets }) => ({ title, components, nets }))
  const blank = emptyWorkspace()
  const run = (name, input, ws = blank) => executeCircuitTool(name, input, ws, opts)
  assert.equal(run('read_uploaded_circuits', { choice: true, diagrams }).isError, false)
  assert.deepEqual(getCircuitClientTools(opts).map(t => t.name), ['compose_circuits'])
  assert.equal(run('compose_circuit', circuits[1]).isError, true)
  assert.equal(run('compose_circuits', { circuits: circuits.slice(0, 3) }).workspace, blank)
  assert.equal(run('compose_circuits', { circuits: [...circuits].reverse() }).isError, true)
  const drawn = run('compose_circuits', { circuits })
  assert.equal(drawn.isError, false, drawn.output)
  assert.deepEqual(drawn.workspace.graphs.map(g => g.title), ['A', 'B', 'C', 'D'])
  const reports = JSON.parse(drawn.output).graphs
  assert.ok(reports[2].initialState.findings.some(f => f.id === 'bypass:L1'))
  assert.deepEqual(reports[3].initialState.liveParts, [])
  const options = ['两灯首尾串接。', '两灯各跨电源两端。', 'L1 被导线短接。', 'L2 右端悬空。']
    .map((reason, i) => ({ label: diagrams[i].label, correct: i === 1, reason }))
  assert.equal(run('answer_uploaded_options', { options: [options[1]] }, drawn.workspace).isError, true)
  const final = run('answer_uploaded_options', { options }, drawn.workspace)
  assert.match(final.finalText, /B（应选）/)
  for (const option of options) assert.ok(final.finalText.includes(option.reason))

  await t.test('an image-only send follows the same checks and recovers from an answer naming only B', async t => {
    const rounds = [
      { name: 'read_uploaded_circuits', input: { choice: true, diagrams } },
      { name: 'compose_circuits', input: { circuits } },
      { text: '只选 B。' },
      { name: 'answer_uploaded_options', input: { options } },
    ]
    let count = 0
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url.endsWith('/circuit-teaching-skill')) {
        return Response.json({ id: 'middle-school-circuits', protocol: 1, instructions: '按题图还原。' })
      }
      assert.ok(url.endsWith('/messages'))
      const request = JSON.parse(init.body)
      assert.ok(request.messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'image' && b.source.file_id === 'quiz-image')))
      const step = rounds[count++]
      if (step.name) assert.ok(request.tools.some(tool => tool.name === step.name))
      const block = step.name ? { type: 'tool_use', id: 'call-' + count, ...step } : { type: 'text', ...step }
      const events = [
        { type: 'content_block_start', index: 0, content_block: block },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: step.name ? 'tool_use' : 'end_turn' } },
        { type: 'message_stop' },
      ]
      return new Response(events.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''),
        { headers: { 'content-type': 'text/event-stream' } })
    })
    globalThis.document = { visibilityState: 'hidden' }
    globalThis.cancelAnimationFrame = () => {}
    t.after(() => { delete globalThis.document; delete globalThis.cancelAnimationFrame })
    useChatStore.setState({ ready: true })
    const file = new File(['fixture'], '选择题.jpg', { type: 'image/jpeg' })
    useDrafts.setState({ drafts: new Map([[null, { text: '', attachments: [{ id: 'photo', file, isImage: true }] }]]) })
    useUploads.setState({ tasks: { photo: { status: 'done', serverId: 'quiz-image' } } })
    assert.equal(sendMessage(null), true)
    const sessionId = useChatStore.getState().activeId
    await new Promise(resolve => {
      const unsubscribe = useChatStore.subscribe(state => {
        if (!state.streaming[sessionId]) { unsubscribe(); resolve() }
      })
    })
    const reply = useChatStore.getState().sessionCache[sessionId].messages.at(-1)
    assert.equal(reply.status, 'done', JSON.stringify(reply.error))
    assert.deepEqual(reply.workspace.graphs.map(g => g.title), ['A', 'B', 'C', 'D'])
    assert.equal(conversationText(reply), final.finalText)
    assert.equal(count, rounds.length)
  })
})

test('preserveUploadedLayout gates tool schema and rejects equivalent branches/trunk redraws', () => {
  const gatedTools = getCircuitClientTools({ preserveUploadedLayout: true })
  assert.equal(gatedTools.some((t) => t.name === 'open_experiment'), false)
  const composeTool = gatedTools.find((t) => t.name === 'compose_circuit')
  assert.ok(composeTool)
  assert.equal('branches' in composeTool.input_schema.properties, false)
  assert.equal('trunk' in composeTool.input_schema.properties, false)
  assert.deepEqual(composeTool.input_schema.required, ['title', 'components', 'nets'])
  assert.ok(composeTool.input_schema.properties.components.items.required.includes('row'))

  const multiTool = gatedTools.find((t) => t.name === 'compose_circuits')
  assert.ok(multiTool)
  assert.equal('branches' in multiTool.input_schema.properties.circuits.items.properties, false)
  assert.equal('trunk' in multiTool.input_schema.properties.circuits.items.properties, false)

  const opts = { preserveUploadedLayout: true }
  const tmpl = executeCircuitTool(
    'open_experiment',
    { circuit: 'two_lamps_parallel' },
    emptyWorkspace(),
    opts
  )
  assert.equal(tmpl.isError, true)

  const branchesCall = executeCircuitTool(
    'compose_circuit',
    {
      title: '等价重画',
      branches: [[{ kind: 'lamp', id: 'L1' }], [{ kind: 'lamp', id: 'L2' }]],
      trunk: [{ kind: 'switch', id: 'S' }, { kind: 'cell', id: 'E' }],
    },
    emptyWorkspace(),
    opts
  )
  assert.equal(branchesCall.isError, true)

  const missingRowCall = executeCircuitTool(
    'compose_circuit',
    {
      title: '缺少行号',
      components: [
        { id: 'S', kind: 'switch' },
        { id: 'E', kind: 'cell' },
        { id: 'L1', kind: 'lamp', row: 1 },
      ],
      nets: [['S.b', 'E.a'], ['S.a', 'L1.a'], ['E.b', 'L1.b']],
    },
    emptyWorkspace(),
    opts
  )
  assert.equal(missingRowCall.isError, true)

  const okCall = executeCircuitTool(
    'compose_circuit',
    {
      title: '按原图排布',
      components: [
        { id: 'S', kind: 'switch', row: 0, closed: false },
        { id: 'E', kind: 'cell', row: 0 },
        { id: 'L1', kind: 'lamp', row: 1 },
        { id: 'L2', kind: 'lamp', row: 1 },
        { id: 'L3', kind: 'lamp', row: 1 },
      ],
      nets: [
        ['S.b', 'E.a'],
        ['S.a', 'L1.a', 'L2.b', 'L3.a'],
        ['E.b', 'L3.b', 'L2.a', 'L1.b'],
      ],
    },
    emptyWorkspace(),
    opts
  )
  assert.equal(okCall.isError, false, okCall.output)
  const okReport = JSON.parse(okCall.output)
  assert.deepEqual(okReport.visualRows, ['第0行: S, E', '第1行: L1, L2, L3'])
  assert.equal(okReport.layoutQuality.crowded, false)
  assert.equal(okReport.layoutQuality.crossingGaps, 0)

  const editPreserved = executeCircuitTool(
    'edit_circuit',
    {
      title: '默认保留坐标',
      edits: [
        { op: 'add', kind: 'switch', id: 'S', x: 150, y: 85, closed: false },
        { op: 'add', kind: 'cell', id: 'E', x: 310, y: 85 },
        { op: 'add', kind: 'lamp', id: 'L1', x: 110, y: 265 },
        { op: 'add', kind: 'lamp', id: 'L2', x: 240, y: 265 },
        { op: 'add', kind: 'lamp', id: 'L3', x: 370, y: 265 },
        { op: 'connect', from: 'S.b', to: 'E.a' },
        { op: 'connect', from: 'S.a', to: 'L1.a' },
        { op: 'connect', from: 'L1.b', to: 'L2.a' },
        { op: 'connect', from: 'L2.b', to: 'L3.a' },
        { op: 'connect', from: 'L3.b', to: 'E.b' },
        { op: 'connect', from: 'L1.a', to: 'L2.b' },
        { op: 'connect', from: 'L1.b', to: 'L3.b' },
      ],
    },
    emptyWorkspace(),
    opts
  )
  assert.equal(editPreserved.isError, false, editPreserved.output)
  const editReport = JSON.parse(editPreserved.output)
  assert.deepEqual(editReport.visualRows, ['第0行: S, E', '第1行: L1, L2, L3'])
})

test('a paper limiting rheostat leaves its far fixed end free and reaches maximum resistance there', () => {
  // 4ef26bef, question 1. Trace each lead from the symbol before tracing the common rails.
  const rows = [
    [{ id: 'V', kind: 'voltmeter', col: 0 }],
    [{ id: 'L', kind: 'lamp', col: 0 }, { id: 'S2', kind: 'switch', aSide: 'left', col: 2 }],
    [{ id: 'R1', kind: 'resistor', col: 0 }, { id: 'S1', kind: 'switch', aSide: 'left', col: 2 }],
    [{ id: 'A', kind: 'ammeter', aSide: 'top', col: 3 }],
    [{ id: 'R2', kind: 'rheostat', col: 0, leads: { fixedA: 'L.left', fixedB: 'open', wiper: 'E.left' },
       params: { maxResistance: 20 } },
     { id: 'E', kind: 'cell', aSide: 'left', col: 1, params: { voltage: 6 } },
     { id: 'S', kind: 'switch', aSide: 'left', col: 2 }],
  ]
  const read = (nets) => executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [
    { label: '第1题', rows, nets, openSwitches: ['S2', 'S1', 'S'], bridges: [] },
  ] }, emptyWorkspace(), { upload: new UploadedCircuits(false) })
  const common = [['L.b', 'V.b', 'S2.a'], ['S2.b', 'S1.b', 'A.a'], ['R1.b', 'S1.a'], ['E.b', 'S.a'], ['S.b', 'A.b']]
  const left = ['L.a', 'V.a', 'R1.a', 'R2.a']
  const wrong = read([...common, [...left, 'R2.c'], ['R2.b', 'E.a']])
  assert.equal(wrong.isError, true, 'The platform must reject the extra wire at the free fixed end')
  const correct = read([...common, left, ['R2.c', 'E.a']])
  assert.equal(correct.isError, false, correct.output)
  const graph = correct.workspace.graphs[0]
  for (const [setting, expected] of [[0, 0.6], [100, 0.2]]) {
    const closed = applyEdits(graph, [{ op: 'set', id: 'S1', closed: true },
      { op: 'set', id: 'S', closed: true }, { op: 'adjust', id: 'R2', value: setting }])
    const current = inspectCircuit(closed).metrics.get('A').current
    assert.ok(Math.abs(current - expected) < 0.0001, `P at ${setting}%: ${current} A (expected ${expected} A)`)
  }
})

test('vertical cell/rheostat circuit with explicit col aligns cleanly with zero crossings and accurate physics', () => {
  const opts = { upload: new UploadedCircuits(false) }
  const rows = [
    [{ id: 'S', kind: 'switch', aSide: 'left', col: 1 }],
    [
      { id: 'E', kind: 'cell', aSide: 'top', col: 0, params: { voltage: 12, internalResistance: 2 } },
      { id: 'B', kind: 'lamp', aSide: 'top', col: 2, params: { ratedVoltage: 12 } },
      { id: 'R', kind: 'rheostat', aSide: 'top', col: 3, setting: 30, params: { maxResistance: 20 },
        leads: { fixedA: 'S.b', fixedB: 'A.b', wiper: 'R.a' } },
    ],
    [{ id: 'A', kind: 'lamp', aSide: 'left', col: 1, params: { ratedVoltage: 12 } }],
  ]
  const nets = [
    ['E.a', 'S.a'],
    ['S.b', 'B.a', 'R.a', 'R.c'],
    ['E.b', 'A.a'],
    ['A.b', 'B.b', 'R.b'],
  ]
  const res = executeCircuitTool(
    'read_uploaded_circuits',
    {
      choice: false,
      diagrams: [{ label: '动路图', rows, nets, openSwitches: ['S'], bridges: [] }],
    },
    emptyWorkspace(),
    opts
  )
  assert.equal(res.isError, false, res.output)
  const report = JSON.parse(res.output)
  assert.equal(report.layoutQuality.crossingGaps, 0)
  assert.equal(report.layoutQuality.crowded, false)
  assert.equal(report.layoutQuality.maxBends, 0)
  assert.deepEqual(report.initialState.openSwitches, ['S'])
  assert.deepEqual(report.initialState.liveParts, [])

  const graph = res.workspace.graphs[0]
  const partById = new Map(graph.parts.map(p => [p.id, p]))
  assert.ok(partById.get('E').x < partById.get('S').x)
  assert.equal(partById.get('S').x, partById.get('A').x)
  assert.ok(partById.get('S').x < partById.get('B').x)
  assert.ok(partById.get('B').x < partById.get('R').x)

  const inspectWithSetting = (setting) => inspectCircuit(applyEdits(graph, [
    { op: 'set', id: 'S', closed: true },
    { op: 'adjust', id: 'R', value: setting },
  ]))
  const at30 = inspectWithSetting(30)
  const at70 = inspectWithSetting(70)
  assert.ok(Math.abs(at30.metrics.get('R').resistance - 14) < 1e-6)
  assert.ok(Math.abs(at70.metrics.get('R').resistance - 6) < 1e-6)
  assert.ok(at70.metrics.get('A').current > at30.metrics.get('A').current)
  assert.ok(at70.metrics.get('A').power > at30.metrics.get('A').power)
  assert.ok(at70.metrics.get('B').voltage < at30.metrics.get('B').voltage)
  assert.ok(at70.metrics.get('B').power < at30.metrics.get('B').power)
})

test('vertical parallel circuit without explicit col still auto-aligns single-element top/bottom rows cleanly', () => {
  const graph = composeCircuit({
    title: '无 col 自动对齐',
    components: [
      { id: 'S', kind: 'switch', row: 0, closed: false },
      { id: 'E', kind: 'cell', row: 1, flipped: true, rotation: 270 },
      { id: 'B', kind: 'lamp', row: 1, flipped: true, rotation: 270 },
      { id: 'R', kind: 'rheostat', row: 1, flipped: true, rotation: 270, setting: 30 },
      { id: 'A', kind: 'lamp', row: 2 },
    ],
    nets: [
      ['E.a', 'S.a'],
      ['S.b', 'B.a', 'R.a', 'R.c'],
      ['E.b', 'A.a'],
      ['A.b', 'B.b', 'R.b'],
    ],
  })
  const partById = new Map(graph.parts.map(p => [p.id, p]))
  assert.ok(partById.get('E').x < partById.get('S').x && partById.get('S').x < partById.get('B').x)
  assert.equal(partById.get('S').x, partById.get('A').x)
  const maxY = graph.parts.reduce((m, p) => Math.max(m, p.y + 70), 320)
  const maxX = Math.max(460, ...graph.parts.map(p => p.x + 80))
  const routed = routeCircuit(graph.parts, graph.wires, maxY, maxX)
  assert.equal(routed.crowded, false)
  assert.equal(routed.routes.filter(r => r.visible !== r.full).length, 0)
})

test('composeCircuit validates explicit col range and strict left-to-right ordering', () => {
  assert.throws(() => composeCircuit({
    title: '负列号',
    components: [{ id: 'E', kind: 'cell', row: 0, col: -1 }],
    nets: [],
  }), /0–15/)
  assert.throws(() => composeCircuit({
    title: '越界列号',
    components: [{ id: 'E', kind: 'cell', row: 0, col: 16 }],
    nets: [],
  }), /0–15/)
  assert.throws(() => composeCircuit({
    title: '非递增列号',
    components: [
      { id: 'E', kind: 'cell', row: 0, col: 2 },
      { id: 'S', kind: 'switch', row: 0, col: 2 },
    ],
    nets: [['E.a', 'S.a']],
  }), /严格递增/)
})

test('mixed vertical and horizontal rows route clean elbows without crossings or duplicate junctions', () => {
  const graph = composeCircuit({
    title: '混合行竖放电路',
    components: [
      { id: 'S', kind: 'switch', row: 0, col: 1, closed: false },
      { id: 'B', kind: 'lamp', row: 0, col: 2 },
      { id: 'R', kind: 'rheostat', row: 0, col: 3, flipped: true, rotation: 270, setting: 30 },
      { id: 'E', kind: 'cell', row: 1, col: 0, flipped: true, rotation: 270 },
      { id: 'A', kind: 'lamp', row: 1, col: 1 },
    ],
    nets: [
      ['E.a', 'S.a'],
      ['S.b', 'B.a', 'R.a', 'R.c'],
      ['E.b', 'A.a'],
      ['A.b', 'B.b', 'R.b'],
    ],
  })
  const junctions = graph.parts.filter(p => p.kind === 'junction')
  const coords = new Set(junctions.map(j => `${j.x},${j.y}`))
  assert.equal(coords.size, junctions.length)

  const cellE = graph.parts.find(p => p.id === 'E')
  const maxY = graph.parts.reduce((m, p) => Math.max(m, p.y + 70), 320)
  const maxX = Math.max(460, ...graph.parts.map(p => p.x + 80))
  const routed = routeCircuit(graph.parts, graph.wires, maxY, maxX)
  assert.equal(routed.crowded, false)
  assert.equal(routed.routes.filter(r => r.visible !== r.full).length, 0)
  const ebIdx = graph.wires.findIndex(w => w.includes('E.b') && w.includes('A.a'))
  assert.ok(ebIdx >= 0)
  assert.ok(routed.routes[ebIdx].points.every(pt => pt.y >= cellE.y))
})

test('sourceless trial-touch partial circuit auto-completes with distinct auxiliary parts and labeled test points', () => {
  const opts = { upload: new UploadedCircuits(false) }
  const rows = [
    [{ id: 'V', kind: 'voltmeter', col: 0, params: { internalResistance: 100 } }],
    [
      { id: 'Rx', kind: 'resistor', col: 0, params: { resistance: 5 } },
      { id: 'A', kind: 'ammeter', col: 1, params: { internalResistance: 1 } },
    ],
  ]
  const nets = [['V.a', 'Rx.a'], ['Rx.b', 'A.a']]
  const testPoints = [
    { label: 'a', pin: 'Rx.b' },
    { label: 'b', pin: 'A.b' },
    { label: 'c', pin: 'V.b' },
  ]
  const res = executeCircuitTool(
    'read_uploaded_circuits',
    { choice: false, diagrams: [{ label: '第12题 试触法', rows, nets, openSwitches: [], bridges: [], testPoints }] },
    emptyWorkspace(),
    opts
  )
  assert.equal(res.isError, false, res.output)
  const report = JSON.parse(res.output)
  assert.deepEqual(report.autoCompleted.auxiliaryPartIds.sort(), ['Eaux', 'Saux'])
  assert.equal(report.layoutQuality.crossingGaps, 0)
  assert.equal(report.layoutQuality.crowded, false)

  const graph = res.workspace.graphs[0]
  assert.equal(graph.parts.find(p => p.id === 'V').auxiliary, undefined)
  assert.equal(graph.parts.find(p => p.id === 'Rx').auxiliary, undefined)
  assert.equal(graph.parts.find(p => p.id === 'A').auxiliary, undefined)
  assert.equal(graph.parts.find(p => p.id === 'Eaux').auxiliary, true)
  assert.equal(graph.parts.find(p => p.id === 'Saux').auxiliary, true)

  const labels = graph.parts.filter(p => p.nodeLabel).map(p => p.nodeLabel).sort()
  assert.deepEqual(labels, ['a', 'b', 'c'])
  const jb = graph.parts.find(p => p.nodeLabel === 'b')
  assert.ok(jb)
  assert.ok(graph.parts.every(p => p === jb || p.kind !== 'junction' || Math.hypot(p.x - jb.x, p.y - jb.y) >= 24))

  for (const w of graph.wires) {
    const touchesAux = w[0].startsWith('Eaux.') || w[1].startsWith('Eaux.') ||
      w[0].startsWith('Saux.') || w[1].startsWith('Saux.')
    if (touchesAux) {
      assert.equal(isAuxiliaryWire(w, graph.parts, graph.auxiliaryWires), true)
    }
    const origPins = ['V.a', 'Rx.a', 'Rx.b', 'A.a', 'A.b', 'V.b']
    if (origPins.includes(w[0]) && origPins.includes(w[1])) {
      assert.equal(isAuxiliaryWire(w, graph.parts, graph.auxiliaryWires), false)
    }
  }

  const outerRes = inspectCircuit(graph)
  assert.ok(!outerRes.findings.some(f => f.id.startsWith('supply-count') || f.id.startsWith('polarity:') || f.id.startsWith('loose:')))
  assert.ok(outerRes.live.has('Rx') && outerRes.live.has('A'))
  assert.equal(outerRes.meters.get('V'), '有电压')
  assert.equal(outerRes.meters.get('A'), '正向偏转')

  const innerRes = inspectCircuit(applyEdits(graph, [{ op: 'set', id: 'Saux', closed: false }]))
  assert.ok(innerRes.live.has('Rx') && innerRes.live.has('A'))
  assert.equal(innerRes.meters.get('V'), '有电压')
  assert.equal(innerRes.meters.get('A'), '正向偏转')
  assert.ok(innerRes.metrics.get('V').voltage > outerRes.metrics.get('V').voltage)
  assert.ok(innerRes.metrics.get('A').current < outerRes.metrics.get('A').current)
})

test('sourceless trial-touch circuit without col or testPoints still auto-completes cleanly without crossings', () => {
  const opts = { upload: new UploadedCircuits(false) }
  const rows = [
    [{ id: 'V', kind: 'voltmeter' }],
    [{ id: 'Rx', kind: 'resistor' }, { id: 'A', kind: 'ammeter' }],
  ]
  const res = executeCircuitTool(
    'read_uploaded_circuits',
    { choice: false, diagrams: [{ label: '无testPoints试触', rows, nets: [['V.a', 'Rx.a'], ['Rx.b', 'A.a']], openSwitches: [], bridges: [] }] },
    emptyWorkspace(),
    opts
  )
  assert.equal(res.isError, false, res.output)
  const report = JSON.parse(res.output)
  assert.deepEqual(report.autoCompleted.auxiliaryPartIds.sort(), ['Eaux', 'Saux'])
  assert.equal(report.layoutQuality.crossingGaps, 0)
  assert.equal(report.layoutQuality.crowded, false)
  const resCheck = inspectCircuit(res.workspace.graphs[0])
  assert.ok(!resCheck.findings.some(f => f.id.startsWith('supply-count') || f.id.startsWith('polarity:')))
})

test('general sourceless parallel network auto-completes with auxiliary cell only and choice questions keep missing supply', () => {
  const opts = { upload: new UploadedCircuits(false) }
  const res = executeCircuitTool(
    'read_uploaded_circuits',
    {
      choice: false,
      diagrams: [{
        label: '无源并联局部图',
        rows: [[{ id: 'R1', kind: 'resistor' }], [{ id: 'R2', kind: 'resistor' }]],
        nets: [['R1.a', 'R2.a'], ['R1.b', 'R2.b']],
        openSwitches: [],
        bridges: [],
      }],
    },
    emptyWorkspace(),
    opts
  )
  assert.equal(res.isError, false, res.output)
  const report = JSON.parse(res.output)
  assert.deepEqual(report.autoCompleted.auxiliaryPartIds, ['Eaux'])
  assert.equal(report.layoutQuality.crossingGaps, 0)
  assert.equal(report.layoutQuality.crowded, false)
  const inspected = inspectCircuit(res.workspace.graphs[0])
  assert.ok(inspected.live.has('R1') && inspected.live.has('R2'))

  const choiceOpts = { upload: new UploadedCircuits(false) }
  const runChoice = (name, input) => executeCircuitTool(name, input, emptyWorkspace(), choiceOpts)
  const choiceRows = [['R1', 'R2']]
  const choiceRead = runChoice('read_uploaded_circuits', {
    choice: true,
    diagrams: [
      { label: 'A', rows: choiceRows, nets: [['R1.b', 'R2.a']], openSwitches: [] },
      { label: 'B', rows: [['E', 'R1', 'R2']], nets: [['E.a', 'R1.a'], ['R1.b', 'R2.a'], ['R2.b', 'E.b']], openSwitches: [] },
    ],
  })
  assert.equal(choiceRead.isError, false, choiceRead.output)
  const composed = runChoice('compose_circuits', {
    circuits: [
      {
        title: 'A',
        components: [{ id: 'R1', kind: 'resistor', row: 0 }, { id: 'R2', kind: 'resistor', row: 0 }],
        nets: [['R1.b', 'R2.a']],
      },
      {
        title: 'B',
        components: [{ id: 'E', kind: 'cell', row: 0 }, { id: 'R1', kind: 'resistor', row: 0 }, { id: 'R2', kind: 'resistor', row: 0 }],
        nets: [['E.a', 'R1.a'], ['R1.b', 'R2.a'], ['R2.b', 'E.b']],
      },
    ],
  })
  assert.equal(composed.isError, false, composed.output)
  assert.equal(composed.workspace.graphs[0].parts.some(p => p.auxiliary), false)
  const summaryA = JSON.parse(composed.output).graphs[0]
  assert.ok(summaryA.whenAllSwitchesClosed.findings.some(f => f.id === 'supply-count'))
})
