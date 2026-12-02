import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { meteredRheostatPaper, paper, schematic, threeLampPaper } from './fixtures/printed-paper.mjs'

const resolver = registerHooks({
  resolve(id, context, next) {
    return next(id.startsWith('.') && id.endsWith('.js') ? id.slice(0, -3) + '.ts' : id, context)
  },
})
const { checkPrintedWiring } = await import('../src/features/experiment/checkPrintedWiring.ts')
const { diagramRegions } = await import('../src/features/experiment/diagramRegions.ts')
const { printedLayout } = await import('../src/features/experiment/printedLayout.ts')
const { printedCells } = await import('../src/features/experiment/printedCells.ts')
const { printedOpenBlades } = await import('../src/features/experiment/printedSwitches.ts')
const { printedResistors } = await import('../src/features/experiment/printedRheostats.ts')
const { UploadedCircuits } = await import('../src/features/experiment/uploadedCircuits.ts')
const { executeCircuitTool } = await import('../src/features/experiment/circuitTools.ts')
const { applyEdits, emptyWorkspace } = await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { photoReadingStream, PhotoReadingFormatError } = await import('../src/services/api/photoReadingStream.ts')
resolver.deregister()

test('uploaded meter branches follow a wide printed diagram and preserve the rheostat response', () => {
  const page = meteredRheostatPaper()
  const upload = new UploadedCircuits(false)
  upload.regionLayout = region => printedLayout(page, region)
  upload.printedCells = printedCells(page)
  upload.openBlades = printedOpenBlades(page)
  const symbols = printedResistors(page, [{ x: 0, y: 0, width: page.width, height: page.height }], upload.printedCells)
  upload.plainResistors = symbols.fixed
  upload.printedRheostats = symbols.rheostats
  upload.openBlades = printedOpenBlades(page)
  const part = (id, kind, col, aSide = 'top', extra) => ({ id, kind, col, aSide, ...extra })
  const rows = [
    [part('G', 'ammeter', 2, 'left')],
    [part('K', 'switch', 0), part('Rx', 'resistor', 3), part('U1', 'voltmeter', 4)],
    [part('B', 'cell', 0, 'top', { params: { voltage: 12, internalResistance: 2 } }), part('U', 'voltmeter', 1)],
    [part('Rp', 'rheostat', 3, 'top', { leads: { fixedA: 'Rx.bottom', fixedB: 'B.bottom', wiper: 'Rp.b' } }),
      part('U2', 'voltmeter', 4)],
  ]
  const nets = [['K.top', 'U.top', 'G.left'], ['G.right', 'Rx.top', 'U1.top'],
    ['Rx.bottom', 'U1.bottom', 'Rp.a', 'U2.top'], ['B.bottom', 'U.bottom', 'Rp.b', 'Rp.c', 'U2.bottom'],
    ['B.top', 'K.bottom']]
  const result = executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [{
    label: '测量路端电压', region: [230, 95, 920, 925], rows, nets, openSwitches: ['K'], bridges: [],
    testPoints: [{ label: 'P', pin: 'Rp.c' }],
  }] }, emptyWorkspace(), { upload })
  assert.equal(result.isError, false, result.output)
  const graph = result.workspace.graphs[0]
  assert.equal(graph.parts.find(p => p.id === 'K').bladeBelow, true)
  const cycled = applyEdits(graph, [{ op: 'set', id: 'K', closed: true }, { op: 'set', id: 'K', closed: false }])
  assert.deepEqual(cycled.parts.find(p => p.id === 'K'), graph.parts.find(p => p.id === 'K'))
  assert.deepEqual(cycled.wires, graph.wires)
  const reading = setting => inspectCircuit(applyEdits(graph, [{ op: 'set', id: 'K', closed: true },
    { op: 'adjust', id: 'Rp', value: setting }])).metrics
  const before = reading(20), after = reading(80)
  const diff = (id, field) => after.get(id)[field] - before.get(id)[field]
  assert.ok(diff('G', 'current') < 0 && diff('U1', 'voltage') < 0)
  assert.ok(diff('U2', 'voltage') > 0 && diff('U', 'voltage') > 0)
  assert.ok(Math.abs(diff('U', 'voltage') / diff('G', 'current') + 2) < 1e-4)
  const meters = Object.fromEntries(graph.parts.filter(p => ['ammeter', 'voltmeter'].includes(p.kind)).map(p => [p.id, p]))
  // Compare distances as fractions of the voltmeter separation so the checks are independent of zoom.
  const span = meters.U1.x - meters.U.x
  assert.ok(Math.abs((meters.G.x - meters.U.x) / span - (274 - 199) / (414 - 199)) < 0.09)
  assert.ok(Math.abs((meters.U2.y - meters.U1.y) / span - (180 - 76) / (414 - 199)) < 0.11)
})

test('sloping open blades on both axes are distinct from an empty wire gap and closed baseline', () => {
  const page = paper(185, 135)
  for (const [x, y, u, v] of [[10,40,42,40],[42,40,61,29],[66,40,100,40],
    [130,12,130,42],[130,42,141,61],[130,66,130,100],
    [10,95,40,95],[65,95,100,95],[10,115,100,115]]) page.stroke(x,y,u,v,2)
  const marks = printedOpenBlades(page)
  assert.equal(marks.length, 2)
  assert.deepEqual(marks.map(m => m.axis).sort(), ['horizontal','vertical'])
})

test('a battery with a printed label near one plate still connects its short side to the resistor lead', () => {
  const page = paper(195, 140)
  for (const [x, y, u, v] of [[25, 45, 65, 45], [65, 38, 100, 38], [100, 38, 100, 52], [100, 52, 65, 52],
    [65, 52, 65, 38], [100, 45, 145, 45], [25, 45, 25, 100], [25, 100, 78, 100],
    [78, 90, 78, 110], [90, 84, 90, 116], [90, 100, 145, 100], [96, 102, 96, 110]]) page.stroke(x, y, u, v, 2)
  const cells = printedCells(page)
  assert.equal(cells[0].positive, 'right')
  const upload = new UploadedCircuits(false)
  upload.printedCells = [...cells, { x: 800, y: 500, positive: 'bottom' }]
  upload.plainResistors = printedResistors(page, [{x: 0, y: 0, width: page.width, height: page.height}], cells).fixed
  assert.deepEqual(upload.plainResistors[0].battery.map(b => [b.pin, b.pole]), [['left', '−']])
  const read = negative => upload.read({ choice: false, diagrams: [{ label: '原图', region: [0, 0, 1000, 1000],
    rows: [[{ id: 'R', kind: 'resistor' }], [{ id: 'E', kind: 'cell', aSide: 'right' }]],
    nets: [['R.a', negative ? 'E.b' : 'E.a']], bridges: [], openSwitches: [] }] })
  assert.throws(() => read(false), /与电源−极共点/)
  assert.doesNotThrow(() => read(true))
})

test('three plain bridge arms keep their fixed-resistor kind when the fourth is a resistance box', () => {
  const page = paper(280, 160)
  for (const [x, y, adjustable] of [[44, 32, false], [160, 32, false], [44, 96, false], [160, 96, true]]) {
    for (const [a, b, c, d] of [[-20, 7, 0, 7], [0, 0, 36, 0], [36, 0, 36, 14],
      [36, 14, 0, 14], [0, 14, 0, 0], [36, 7, 56, 7]]) page.stroke(x + a, y + b, x + c, y + d, 2)
    if (adjustable) page.stroke(x + 6, y + 20, x + 30, y - 7, 2)
  }
  const marks = printedResistors(page, [{ x: 0, y: 0, width: page.width, height: page.height }], [])
  assert.equal(marks.fixed.length, 3)
  const upload = new UploadedCircuits(false)
  upload.plainResistors = marks.fixed
  const parts = ['R1', 'Rx', 'R2', 'R'].map(id => ({ id, kind: 'resistanceBox' }))
  const read = () => upload.read({ choice: false, diagrams: [{ label: '图丁', region: [0, 0, 1000, 1000],
    rows: [parts.slice(0, 2), parts.slice(2)], nets: [['R1.a', 'R2.a'], ['R1.b', 'Rx.a'], ['R2.b', 'R.a'], ['Rx.b', 'R.b']],
    openSwitches: [], bridges: [] }] })
  assert.throws(read, /3 个双端普通电阻框/)
  for (const p of parts.slice(0, 3)) p.kind = 'resistor'
  assert.doesNotThrow(read)
})

test('paper traces distinguish a free end beside a passing wiper wire from a real strap to the battery rail', () => {
  for (const tied of [false, true]) {
    const page = paper(200, 135)
    for (const [x, y, u, v] of [[64, 49, 112, 49], [112, 49, 112, 63], [112, 63, 64, 63],
      [64, 63, 64, 49], [25, 56, 64, 56], [88, 49, 88, 29], [88, 29, 152, 29], [152, 29, 152, 106],
      [152, 106, 106, 106], [106, 91, 106, 121], [96, 98, 96, 114], [96, 106, 25, 106]]) {
      page.stroke(x, y, u, v, 2)
    }
    if (tied) page.stroke(112, 56, 152, 56, 2)
    const { rheostats: [evidence] } = printedResistors(page, [{ x: 0, y: 0, width: page.width, height: page.height }], printedCells(page))
    assert.deepEqual(evidence.ends, { left: 'wired', right: tied ? 'wired' : 'open' })
    assert.deepEqual(evidence.wiperTies, tied ? ['right'] : [])
    assert.deepEqual(evidence.battery.map(p => [p.pin, p.pole]), tied ? [['wiper', '+'], ['right', '+']] : [['wiper', '+']])
    const source = (fixedB, net) => {
      const upload = new UploadedCircuits(false)
      upload.regionResistors = () => ({ rheostats: [evidence], fixed: [] })
      const rows = [[{ id: 'R', kind: 'rheostat', leads: { fixedA: 'E.b', fixedB, wiper: 'E.a' } }],
        [{ id: 'E', kind: 'cell', aSide: 'right' }]]
      return () => upload.read({ choice: false, diagrams: [{ label: '图', region: [0, 0, 1000, 1000],
        rows, nets: [['R.a', 'E.b'], net], openSwitches: [], bridges: [] }] })
    }
    const free = source('open', ['R.c', 'E.a'])
    const strap = source('E.a', ['R.c', 'R.b', 'E.a'])
    assert.doesNotThrow(tied ? strap : free)
    assert.throws(tied ? free : strap, /原图上/)
  }
})

test('unequal battery plates identify the long side on either axis, excluding capacitor plates', () => {
  for (const [vertical, firstLong, expected] of [
    [false, false, 'right'], [false, true, 'left'], [true, true, 'top'], [true, false, 'bottom'],
    [false, false, undefined],
  ]) {
    const page = paper(150, 150)
    const line = (x, y, u, v) => vertical ? page.stroke(y, x, v, u, 2) : page.stroke(x, y, u, v, 2)
    line(30, 70, 65, 70)
    line(76, 70, 112, 70)
    const lengths = expected ? (firstLong ? [18, 10] : [10, 18]) : [15, 15]
    for (const [i, x] of [65, 76].entries()) line(x, 70 - lengths[i], x, 70 + lengths[i])
    assert.deepEqual(printedCells(page).map(c => c.positive), expected ? [expected] : [])
  }
})

test('meter polarity uses a closed-switch copy for unmarked meters and preserves specified reverse connections', () => {
  const draw = (meterPolarity, positive) => {
    const upload = new UploadedCircuits(false)
    upload.checkMeterPolarity = true
    const rows = [[{ id: 'E', kind: 'cell', aSide: 'left' }, { id: 'S', kind: 'switch', aSide: 'left' }],
      [{ id: 'A', kind: 'ammeter', aSide: positive ? 'left' : 'right', meterPolarity }, { id: 'L', kind: 'lamp' }],
      [{ id: 'V', kind: 'voltmeter', aSide: positive ? 'left' : 'right', meterPolarity }]]
    const a = positive ? '.a' : '.b', b = positive ? '.b' : '.a'
    const nets = [['E.a', 'A' + a], ['A' + b, 'L.a', 'V' + a], ['L.b', 'V' + b, 'S.b'], ['E.b', 'S.a']]
    return executeCircuitTool('read_uploaded_circuits', { choice: false,
      diagrams: [{ label: '原图', rows, nets, openSwitches: ['S'], bridges: [] }] }, emptyWorkspace(), { upload })
  }
  assert.match(draw(undefined, false).output, /meterPolarity/)
  const reversed = draw('unmarked', false)
  assert.equal(reversed.isError, true)
  assert.match(reversed.output, /A、V 反向偏转/)
  for (const [marking, positive] of [['unmarked', true], ['specified', false]]) {
    const correct = draw(marking, positive)
    assert.equal(correct.isError, false, correct.output)
    const graph = correct.workspace.graphs[0]
    assert.equal(graph.parts.find(p => p.id === 'S').closed, false)
    const closed = inspectCircuit(applyEdits(graph, [{ op: 'set', id: 'S', closed: true }]))
    for (const id of ['A', 'V']) {
      assert.equal(graph.parts.find(p => p.id === id).meterPolarity, marking)
      assert.equal(closed.meters.get(id) === '反向偏转', !positive)
    }
  }
})

test('worksheet detail includes both sides of a broken loop and keeps the adjacent question separate', () => {
  const page = paper(900, 1200)
  for (const y of [180, 710]) {
    page.stroke(100, y, 190, y)
    page.stroke(215, y, 340, y)
    page.stroke(340, y, 340, y + 120)
    page.stroke(340, y + 120, 215, y + 120)
    page.stroke(190, y + 120, 100, y + 120)
    page.stroke(100, y + 120, 100, y)
  }
  const regions = diagramRegions(page)
  assert.equal(regions.length, 2)
  for (const [i, y] of [180, 710].entries()) {
    const box = regions[i]
    assert.ok(box.x < 100 && box.x + box.width > 340 && box.y < y && box.y + box.height > y + 120)
  }
  assert.ok(regions[0].y + regions[0].height < regions[1].y)
})

async function readCandidate(text, stop_reason = 'end_turn', previousDiagram) {
  async function* events() {
    yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }
    for (let i = 0; i < text.length; i += 9) {
      yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 9) } }
    }
    yield { type: 'content_block_stop', index: 0 }
    yield { type: 'message_delta', delta: { stop_reason } }
    yield { type: 'message_stop' }
  }
  return Array.fromAsync(photoReadingStream(events(), previousDiagram))
}

test('a photo reading streams model thinking while buffering its structured answer', async () => {
  const thinking = [
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先看电源。' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signed-read' } },
    { type: 'content_block_stop', index: 0 },
  ]
  async function* events() {
    yield* thinking
    yield { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '{"question":"请标明电源方向。"}' } }
    yield { type: 'content_block_stop', index: 1 }
    yield { type: 'message_delta', delta: { stop_reason: 'end_turn' } }
  }
  const output = photoReadingStream(events())
  for (const event of thinking) assert.deepEqual((await output.next()).value, event)
  const remaining = await Array.fromAsync(output)
  assert.equal(remaining[0].index, 1)
  assert.equal(remaining[1].index, 1)
  assert.equal(remaining[0].content_block.type, 'text')
  assert.match(remaining[0].content_block.text, /"action":"clarify"/)
  assert.equal(remaining.some(event => event.type === 'content_block_delta'), false)
})

test('a complete private photo reading emits only the model candidate, including split double-bar tool text', async () => {
  const cell = { id: 'BAT', kind: 'cell', aSide: 'left' }
  const lamp = { id: 'L1', kind: 'lamp' }
  const diagram = { label: '原图', rows: [[cell], [lamp]], nets: [['BAT.a', 'L1.b']], openSwitches: [], bridges: [] }
  const legacy = { ...diagram, components: [cell, lamp], rows: [['BAT'], ['L1']], preciseLayout: true }
  const captured = '我需要先精确登记图中的元件和节点。\n<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="read_uploaded_circuits">' +
    '<｜｜DSML｜｜ parameter name="choice" string="false">false</｜｜DSML｜｜ parameter>' +
    '<｜｜DSML｜｜ parameter name="diagrams" string="false">' + JSON.stringify([legacy]) +
    '</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>'
  for (const text of [captured, JSON.stringify(diagram), '```json\n' + JSON.stringify(diagram) + '\n```']) {
    const events = await readCandidate(text)
    const blocks = events.filter(e => e.type === 'content_block_start').map(e => e.content_block)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].name, 'read_uploaded_circuits')
    assert.deepEqual(blocks[0].input, { choice: false, diagrams: [diagram] })
    assert.equal(events.some(e => e.type === 'content_block_delta'), false)
    assert.equal(events.at(-2).delta.stop_reason, 'tool_use')
  }
  await assert.rejects(readCandidate(captured.replace('read_uploaded_circuits', 'edit_circuit')), PhotoReadingFormatError)
  await assert.rejects(readCandidate(JSON.stringify({ ...legacy, rows: [['L1'], ['L1']] })), PhotoReadingFormatError)
  await assert.rejects(readCandidate('{"rows":[],"rows":[]}'), PhotoReadingFormatError)
  await assert.rejects(readCandidate(captured, 'max_tokens'), /接线数据被截断/)
  const clarified = await readCandidate('{"question":"交点是否有实心点？"}')
  assert.match(clarified[0].content_block.text, /交点是否有实心点/)
})

test('photo-side pins and explicit AI corrections preserve all other observed fields', async () => {
  const candidate = {
    label: '原图',
    rows: [[{ id: 'E', kind: 'cell', aSide: 'right', params: { voltage: 4.5 } },
      { id: 'S', kind: 'switch', aSide: 'right' }],
      ['L1', 'L2', 'L3'].map(id => ({ id, kind: 'lamp' }))],
    nets: [['E.right', 'S.left'], ['E.left', 'L1.left'], ['S.right', 'L3.right']],
    openSwitches: ['S'], bridges: [], rowGapRatio: 2.4,
  }
  const previous = (await readCandidate(JSON.stringify(candidate)))[0].content_block.input.diagrams[0]
  const replace = {
    nets: [['E.right', 'S.left'], ['E.left', 'L1.left', 'L2.right', 'L3.left'],
      ['S.right', 'L1.right', 'L2.left', 'L3.right']],
    bridges: [{ row: 1, pin: 'L1.left', side: 'below', heightRatio: 0.65 },
      { row: 1, pin: 'S.right', side: 'above', heightRatio: 0.85 }],
  }
  const full = (await readCandidate(JSON.stringify({ ...candidate, ...replace })))[0].content_block.input
  const patch = JSON.stringify({ replace })
  const fixed = (await readCandidate(patch, 'end_turn', previous))[0].content_block.input
  assert.deepEqual(fixed, full)
  const [diagram] = fixed.diagrams
  assert.deepEqual(diagram.nets, [['E.a', 'S.b'], ['E.b', 'L1.a', 'L2.b', 'L3.a'], ['S.a', 'L1.b', 'L2.a', 'L3.b']])
  assert.deepEqual(diagram.bridges, [{ ...replace.bridges[0], pin: 'L1.a' }, { ...replace.bridges[1], pin: 'S.a' }])
  assert.equal(diagram.rows[0][0].params.voltage, 4.5)
  assert.deepEqual(previous.nets[1], ['E.b', 'L1.a'])
  const draw = diagram => executeCircuitTool('read_uploaded_circuits', { choice: false, diagrams: [diagram] },
    emptyWorkspace(), { upload: new UploadedCircuits(false) })
  assert.equal(draw(diagram).isError, false)
  const duplicate = (await readCandidate(JSON.stringify({ ...candidate, nets: [['E.right', 'E.a']] })))[0].content_block.input.diagrams[0]
  assert.match(draw(duplicate).output, /同一个端子/)
  await assert.rejects(readCandidate(patch), /首次读图/)
  for (const invalid of ['{"replace":{}}', '{"replace":{"unknown":[]}}', '{"replace":{"nets":[]},"rows":[]}',
    '{"replace":{"__proto__":{}}}', '{"nets":[]}']) {
    await assert.rejects(readCandidate(invalid, 'end_turn', previous), PhotoReadingFormatError)
  }
  const rotated = { ...candidate, rows: [[{ id: 'E', kind: 'cell', aSide: 'top' }, { id: 'S', kind: 'switch', aSide: 'bottom' }]],
    nets: [['E.top', 'S.top'], ['E.bottom', 'S.bottom']] }
  assert.deepEqual((await readCandidate(JSON.stringify(rotated)))[0].content_block.input.diagrams[0].nets,
    [['E.a', 'S.b'], ['E.b', 'S.a']])
  for (const pin of ['E.top', 'missing.left']) {
    await assert.rejects(readCandidate(JSON.stringify({ ...candidate, nets: [[pin, 'L1.a']] })), PhotoReadingFormatError)
  }
})

test('photo auditing can reject an AI drawing but only an AI tool call can publish one', () => {
  const paper = schematic([125, 335])
  paper.stroke(40, 155, 235, 155)
  paper.stroke(235, 155, 235, 230)
  const check = checkPrintedWiring(paper)
  assert.equal(typeof check.verify, 'function')
  assert.match(check.landmarks, /刀片断开/)
  const upload = new UploadedCircuits(false)
  upload.photoCheck = check
  const base = emptyWorkspace()
  const rows = [
    [
      { id: 'B', kind: 'cell', aSide: 'right' },
      { id: 'K', kind: 'switch', aSide: 'right' },
    ],
    [
      { id: 'A', kind: 'lamp' },
      { id: 'D', kind: 'lamp' },
    ],
  ]
  function model(nets, openSwitches, bridges) {
    return executeCircuitTool(
      'read_uploaded_circuits',
      { choice: false, diagrams: [{ label: 'AI circuit', rows, nets, openSwitches, bridges }] },
      base,
      { upload }
    )
  }
  const wrong = model(
    [
      ['B.a', 'K.b'],
      ['B.b', 'A.a'],
      ['A.b', 'D.a'],
      ['D.b', 'K.a'],
    ],
    [],
    []
  )
  assert.equal(wrong.isError, true)
  assert.match(wrong.output, /刀片有可见间隙/)
  assert.match(wrong.output, /连续导线漏录/)
  assert.match(wrong.output, /A 上方.*跨线/)
  assert.equal(wrong.workspace, base)
  assert.ok(upload.awaitingRead)
  const unbuildable = model(
    [['B.a', 'K.b'], ['B.b', 'A.a'], ['A.b', 'D.a'], ['D.b', 'K.a']],
    [],
    [{ row: 1, pin: 'D.b', side: 'below' }]
  )
  assert.equal(unbuildable.isError, true)
  assert.match(unbuildable.output, /没有属于 D.b 节点的跨线/)
  assert.match(unbuildable.output, /刀片有可见间隙/)
  assert.match(unbuildable.output, /连续导线漏录/)
  assert.match(unbuildable.output, /A 上方.*跨线/)
  assert.equal(unbuildable.workspace, base)
  assert.ok(upload.awaitingRead)
  const nets = [
    ['B.a', 'K.b'],
    ['B.b', 'A.a', 'A.b', 'D.a'],
    ['D.b', 'K.a'],
  ]
  const inverted = model(nets, ['K'], [{ row: 1, pin: 'A.a', side: 'below' }])
  assert.equal(inverted.isError, true)
  assert.match(inverted.output, /上方/)
  assert.equal(inverted.workspace, base)
  const right = model(nets, ['K'], [{ row: 1, pin: 'A.a', side: 'above' }])
  assert.equal(right.isError, false, right.output)
  assert.equal(right.workspace.graphs[0].title, 'AI circuit')
  assert.equal(right.workspace.graphs[0].parts.find((p) => p.id === 'K').closed, false)
})
test('unclear and blank photos have no optical veto', () => {
  assert.equal(checkPrintedWiring(paper()), undefined)
  const cut = schematic([125, 335])
  cut.stroke(40, 120, 40, 135, 8, 255)
  assert.equal(checkPrintedWiring(cut), undefined)
})

test('a verified two-row photo uses an optional AI row spacing without changing symbols or jumpers', async () => {
  const photo = threeLampPaper()
  const check = checkPrintedWiring(photo)
  assert.match(check.landmarks, /整图宽度的 0\.37 倍/)
  assert.match(check.landmarks, /上方[^。]*0\.18 倍/)
  assert.match(check.landmarks, /下方[^。]*0\.10 倍/)
  assert.equal(check.draft.rowGapRatio, 0.37)
  assert.deepEqual(check.draft.openSwitches, ['S'])
  const candidate = {
    label: '原图',
    rows: [[{ id: 'E', kind: 'cell', aSide: 'right' }, { id: 'S', kind: 'switch', aSide: 'right' }],
      ['L1', 'L2', 'L3'].map(id => ({ id, kind: 'lamp' }))],
    nets: [['E.a', 'S.b'], ['E.b', 'L1.a', 'L2.b', 'L3.a'], ['S.a', 'L1.b', 'L2.a', 'L3.b']],
    openSwitches: ['S'],
    bridges: [{ row: 1, pin: 'L1.a', side: 'below' }, { row: 1, pin: 'L1.b', side: 'above' }],
  }
  async function draw(rowGapRatio, bridges = candidate.bridges) {
    const events = await readCandidate(JSON.stringify({ ...candidate, bridges, rowGapRatio }))
    const block = events[0].content_block
    const upload = new UploadedCircuits(false)
    upload.photoCheck = check
    const result = executeCircuitTool(block.name, block.input, emptyWorkspace(), { upload })
    assert.equal(result.isError, false, result.output)
    return result.workspace.graphs[0]
  }
  const legacy = await draw()
  const spaced = await draw(0.37)
  const part = (graph, id) => graph.parts.find(p => p.id === id)
  const gap = graph => part(graph, 'L1').y - part(graph, 'E').y
  assert.equal(gap(spaced), Math.round(0.37 * (496 - 40)))
  assert.ok(gap(spaced) > gap(legacy))
  assert.deepEqual(spaced.wires, legacy.wires)
  assert.deepEqual(spaced.parts.map(({ y, ...p }) => p), legacy.parts.map(({ y, ...p }) => p))
  assert.equal(part(spaced, 'S').closed, false)
  const shaped = await draw(0.37, candidate.bridges.map(b => ({ ...b, heightRatio: b.side === 'above' ? 0.18 : 0.10 })))
  assert.deepEqual(shaped.wires, spaced.wires)
  const lampY = part(shaped, 'L1').y
  const strokeYs = shaped.parts.filter(p => p.kind === 'junction').map(p => p.y)
  assert.ok(strokeYs.includes(lampY - Math.round((496 - 40) * 0.18)))
  assert.ok(strokeYs.includes(lampY + 62))
  assert.deepEqual(await draw(0.37, candidate.bridges.map(b => ({ ...b, heightRatio: 1000 }))), spaced)
  for (const unusable of [0.1, -1, 10, '0.37']) {
    assert.deepEqual(await draw(unusable), legacy)
  }
})

test('optical drafts from printed photos pass single-turn reading and verification, including single fenced JSON prose', async () => {
  const shortedTwoLamp = schematic([150, 310])
  shortedTwoLamp.stroke(105, 230, 105, 190)
  shortedTwoLamp.stroke(105, 190, 195, 190)
  shortedTwoLamp.stroke(195, 190, 195, 230)

  for (const photo of [threeLampPaper(), shortedTwoLamp]) {
    const check = checkPrintedWiring(photo)
    assert.ok(check?.draft)
    const rawEvents = await readCandidate(JSON.stringify({ label: '原图', ...check.draft }))
    const rawBlock = rawEvents[0].content_block
    const uploadRaw = new UploadedCircuits(false)
    uploadRaw.photoCheck = check
    const rawRes = executeCircuitTool(rawBlock.name, rawBlock.input, emptyWorkspace(), { upload: uploadRaw })
    assert.equal(rawRes.isError, false, rawRes.output)

    const annotated = {
      label: '原图',
      ...check.draft,
      rows: check.draft.rows.map(row => row.map(part =>
        part.kind === 'cell' ? { ...part, params: { voltage: 6 } } : part)),
    }
    const proseEvents = await readCandidate('已核对原图如下：\n```json\n' + JSON.stringify(annotated) + '\n```')
    const proseBlock = proseEvents[0].content_block
    const uploadProse = new UploadedCircuits(false)
    uploadProse.photoCheck = check
    const proseRes = executeCircuitTool(proseBlock.name, proseBlock.input, emptyWorkspace(), { upload: uploadProse })
    assert.equal(proseRes.isError, false, proseRes.output)
    assert.equal(proseRes.workspace.graphs[0].parts.find(p => p.kind === 'cell').params.voltage, 6)
  }

  await assert.rejects(
    readCandidate('```json\n{"a":1}\n```\n```json\n{"b":2}\n```'),
    PhotoReadingFormatError
  )
  await assert.rejects(
    readCandidate('说明如下：\n```json\n{"rows":[],"rows":[]}\n```'),
    PhotoReadingFormatError
  )
})
