import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import vm from 'node:vm'

const hooks = registerHooks({
  resolve(id, context, next) {
    return next(id.startsWith('.') && id.endsWith('.js') ? id.slice(0, -3) + '.ts' : id, context)
  },
})
const { emptyGraph, newPiece, isSupply, terminals } = await import('../src/features/experiment/editorGraph.ts')
const { portsFor } = await import('../src/features/experiment/teachingParts.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
hooks.deregister()

const page = readFileSync(new URL('../循图问电-动态助手.html', import.meta.url), 'utf8')
const code = page.slice(page.indexOf('const xiaoluTerminalLayout ='), page.indexOf('const xiaoluRoutes ='))
const layout = vm.runInNewContext(code + '\nxiaoluTerminalLayout', { s: { Ui: portsFor }, w: { UQ: isSupply, Qu: terminals } })
const sample = () => ({
  ...emptyGraph(),
  parts: [
    newPiece('cell', 'E', { x: 250, y: 60 }),
    newPiece('lamp', 'L1', { x: 250, y: 180 }),
    newPiece('junction', 'J1', { x: 85, y: 180 }),
    newPiece('junction', 'J2', { x: 415, y: 180 }),
  ],
  wires: [['E.a', 'J1.a'], ['E.b', 'J2.a'], ['J1.a', 'L1.b'], ['J2.a', 'L1.a']],
  currentLabels: { 'J1.a|L1.b': 'I' },
})

test('横放灯的两端自动朝向相邻接点，原电源极性、电流、接线及标注保持', () => {
  const old = sample()
  const graph = layout.arrange(old, null)
  assert.equal(graph.parts[1].flipped, true)
  assert.equal(old.parts[1].flipped, undefined)
  assert.equal(graph.parts[0], old.parts[0])
  assert.equal(graph.wires, old.wires)
  assert.equal(graph.currentLabels, old.currentLabels)
  const before = inspectCircuit(old), after = inspectCircuit(graph)
  assert(before.wireCurrents.size)
  assert.deepEqual(before.wireCurrents, after.wireCurrents)
  assert.deepEqual(before.pinPotentials, after.pinPotentials)
  assert.equal(layout.arrange(graph, null), graph)
  assert.equal(layout.display(old).parts[1].flipped, true)
})

test('竖放两端自动选向，三端开关与实拍还原图保持给定方位', () => {
  const graph = sample()
  graph.parts[1].rotation = 270
  graph.parts[2].y = 70
  graph.parts[3].y = 290
  graph.parts[1].flipped = true
  const selector = newPiece('changeover', 'S2', { x: 550, y: 160 })
  graph.parts.push(selector)
  graph.wires.push(['J1.a', 'S2.a'], ['J2.a', 'S2.b'])
  const next = layout.arrange(graph, null)
  assert.equal(next.parts[1].flipped, false)
  assert.equal(next.parts[1].rotation, 270)
  assert.equal(next.parts.at(-1), selector)
  const twin = { ...graph, realLab: { stage: 'verify' } }
  assert.equal(layout.arrange(twin, null), twin)
})

test('临时指定朝向在刷新和通断操作时保持，下一次拖动后重新选向', () => {
  const old = layout.arrange(sample(), null)
  const manual = { ...old, parts: old.parts.map(p => p.id === 'L1' ? { ...p, flipped: undefined } : p) }
  const override = layout.arrange(manual, old, [{ op: 'move', id: 'L1', flipped: false }])
  assert.equal(override.parts[1].flipped, false)
  assert.equal(layout.display(JSON.parse(JSON.stringify(override))).parts[1].flipped, false)
  const opened = { ...override, parts: override.parts.map(p => p.id === 'L1' ? { ...p, closed: false } : p) }
  assert.equal(layout.arrange(opened, override).parts[1].flipped, false)
  const moved = { ...opened, parts: opened.parts.map(p => p.id === 'J1' ? { ...p, x: p.x + 8 } : p) }
  assert.equal(layout.arrange(moved, opened).parts[1].flipped, true)
})
