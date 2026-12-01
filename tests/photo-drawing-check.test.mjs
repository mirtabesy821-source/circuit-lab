import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const resolver = registerHooks({
  resolve(id, context, next) {
    return next(id.startsWith('.') && id.endsWith('.js') ? id.slice(0, -3) + '.ts' : id, context)
  },
})
const { checkPrintedWiring } = await import('../src/features/experiment/checkPrintedWiring.ts')
const { UploadedCircuits } = await import('../src/features/experiment/uploadedCircuits.ts')
const { executeCircuitTool } = await import('../src/features/experiment/circuitTools.ts')
const { emptyWorkspace } = await import('../src/features/experiment/editorGraph.ts')
const { photoReadingStream, PhotoReadingFormatError } = await import('../src/services/api/photoReadingStream.ts')
resolver.deregister()

async function readCandidate(text, stop_reason = 'end_turn') {
  async function* events() {
    yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }
    for (let i = 0; i < text.length; i += 9) {
      yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 9) } }
    }
    yield { type: 'content_block_stop', index: 0 }
    yield { type: 'message_delta', delta: { stop_reason } }
    yield { type: 'message_stop' }
  }
  return Array.fromAsync(photoReadingStream(events()))
}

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

function paper(width = 510, height = 310) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  function stroke(x, y, u, v, size = 3, color = 0) {
    const dx = u - x,
      dy = v - y,
      squared = dx * dx + dy * dy
    for (
      let py = Math.max(0, Math.floor(Math.min(y, v) - size));
      py <= Math.min(height - 1, Math.max(y, v) + size);
      py++
    ) {
      for (
        let px = Math.max(0, Math.floor(Math.min(x, u) - size));
        px <= Math.min(width - 1, Math.max(x, u) + size);
        px++
      ) {
        const t = squared ? Math.max(0, Math.min(1, ((px - x) * dx + (py - y) * dy) / squared)) : 0
        if (Math.hypot(px - x - t * dx, py - y - t * dy) <= size / 2)
          data.fill(color, (py * width + px) * 4, (py * width + px) * 4 + 3)
      }
    }
  }
  function circle(x, y, r) {
    for (let i = 0; i < 90; i++) {
      const a = (i * Math.PI) / 45,
        b = ((i + 1) * Math.PI) / 45
      stroke(x + r * Math.cos(a), y + r * Math.sin(a), x + r * Math.cos(b), y + r * Math.sin(b))
    }
  }
  return { width, height, data, stroke, circle }
}

function schematic(lamps) {
  const p = paper()
  const { stroke, circle } = p
  stroke(40, 70, 150, 70)
  stroke(150, 56, 150, 84)
  stroke(168, 49, 168, 91)
  stroke(168, 70, 237, 70)
  stroke(237, 48, 275, 70)
  circle(275, 70, 8)
  stroke(283, 70, 470, 70)
  stroke(40, 70, 40, 230)
  stroke(470, 70, 470, 230)
  let end = 40
  for (const x of lamps) {
    stroke(end, 230, x - 22, 230)
    circle(x, 230, 22)
    stroke(x - 12, 218, x + 12, 242)
    stroke(x - 12, 242, x + 12, 218)
    end = x + 22
  }
  stroke(end, 230, 470, 230)
  return p
}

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
  assert.equal(wrong.workspace, base)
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
  const photo = schematic([150, 220, 290])
  photo.stroke(185, 230, 185, 152)
  photo.stroke(185, 152, 470, 152)
  photo.stroke(40, 230, 40, 274)
  photo.stroke(40, 274, 255, 274)
  photo.stroke(255, 274, 255, 230)
  const check = checkPrintedWiring(photo)
  assert.match(check.landmarks, /相邻灯泡中心距的 2\.29 倍/)
  const candidate = {
    label: '原图',
    rows: [[{ id: 'E', kind: 'cell', aSide: 'right' }, { id: 'S', kind: 'switch', aSide: 'right' }],
      ['L1', 'L2', 'L3'].map(id => ({ id, kind: 'lamp' }))],
    nets: [['E.a', 'S.b'], ['E.b', 'L1.a', 'L2.b', 'L3.a'], ['S.a', 'L1.b', 'L2.a', 'L3.b']],
    openSwitches: ['S'],
    bridges: [{ row: 1, pin: 'L1.a', side: 'below' }, { row: 1, pin: 'L1.b', side: 'above' }],
  }
  async function draw(rowGapRatio) {
    const events = await readCandidate(JSON.stringify({ ...candidate, rowGapRatio }))
    const block = events[0].content_block
    const upload = new UploadedCircuits(false)
    upload.photoCheck = check
    const result = executeCircuitTool(block.name, block.input, emptyWorkspace(), { upload })
    assert.equal(result.isError, false, result.output)
    return result.workspace.graphs[0]
  }
  const legacy = await draw()
  const spaced = await draw(2.29)
  const part = (graph, id) => graph.parts.find(p => p.id === id)
  const gap = graph => part(graph, 'L1').y - part(graph, 'E').y
  assert.equal(gap(spaced), Math.round(2.29 * (part(legacy, 'L2').x - part(legacy, 'L1').x)))
  assert.ok(gap(spaced) > gap(legacy))
  assert.deepEqual(spaced.wires, legacy.wires)
  assert.deepEqual(spaced.parts.map(({ y, ...p }) => p), legacy.parts.map(({ y, ...p }) => p))
  assert.equal(part(spaced, 'S').closed, false)
  for (const unusable of [0.5, -1, 1000, '2.29']) {
    assert.deepEqual(await draw(unusable), legacy)
  }
})
