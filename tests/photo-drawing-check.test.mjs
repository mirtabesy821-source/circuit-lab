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
resolver.deregister()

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
  assert.equal(typeof check, 'function')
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
