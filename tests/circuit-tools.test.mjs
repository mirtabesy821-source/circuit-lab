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
    if (url === sourceRoot + 'services/api/client.ts') {
      const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' })
      return { format: 'module', shortCircuit: true, source }
    }
    return next(url, context)
  },
})

const { readMessageEvent } = await import('../src/services/api/parseEvent.ts')
const { useSettings } = await import('../src/services/settings.ts')
const { emptyWorkspace } = await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { routeCircuit } = await import('../src/features/experiment/wireRoute.ts')
const { composeCircuit, executeCircuitTool } =
  await import('../src/features/experiment/circuitTools.ts')
const { applyToolWorkspace, completeCanvasReply, conversationText, getSessionCanvas } =
  await import('../src/features/experiment/sessionCanvas.ts')
resolver.deregister()
delete globalThis.__API_ORIGIN__

test('thinking mode defaults to enabled when localStorage has not disabled it', () => {
  assert.equal(useSettings.getState().thinking, true)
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
