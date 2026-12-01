import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const hooks = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.includes('/features/experiment/') && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
})
const { newPiece, templateWorkspace, pairKey } = await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { currentMeasurement } = await import('../src/features/experiment/currentMeasurement.ts')
hooks.deregister()

function measure(graph) {
  const inspection = inspectCircuit(graph)
  const meter = graph.parts.find(p => ['ammeter', 'galvanometer'].includes(p.kind))
  return { ...currentMeasurement(graph, meter, inspection), metric: inspection.metrics.get(meter.id) }
}
const parallel = meterPosition => templateWorkspace({
  action: 'open_experiment', circuit: 'parallel_current_measurement', meterPosition,
}).graphs[0]
function circuit(components, wires) {
  return { title: '测量电流', parts: components.map(([kind, id]) => newPiece(kind, id, { x: 0, y: 0 })), wires }
}

test('parallel ammeter highlights its own lamp branch until each fork, including with the supply switch open', () => {
  for (const [index, lamp, other] of [['branch1', 'L1', 'L2'], ['branch2', 'L2', 'L1']]) {
    const g = parallel(index)
    for (const closed of [false, true]) {
      g.parts.find(p => p.id === 'S').closed = closed
      const m = measure(g)
      assert.equal(m.kind, 'series')
      assert.deepEqual(m.targets, [lamp])
      assert.ok(m.wires.has(pairKey(lamp + '.b', 'A.a')))
      assert.ok(m.pins.has(lamp + '.a'))
      assert.ok(!m.pins.has(other + '.a') && !m.pins.has('E.a'))
      assert.equal((m.metric?.current ?? 0) > 0, closed)
    }
  }
})

test('main ammeter marks the supply branch and its open switch, never a single parallel lamp', () => {
  const g = parallel('main')
  const off = measure(g)
  assert.equal(off.kind, 'main')
  assert.deepEqual(off.targets, ['E'])
  assert.deepEqual(off.interrupted, ['S'])
  assert.ok(!off.pins.has('L1.a') && !off.pins.has('L2.a'))
  g.parts.find(p => p.id === 'S').closed = true
  const on = measure(g)
  assert.deepEqual(on.interrupted, [])
  assert.ok(on.metric.signedCurrent > 0)
})

test('a resistor in series with the main ammeter carries the total current', () => {
  const g = parallel('main')
  const tie = g.wires.findIndex(([a, b]) => pairKey(a, b) === pairKey('S.b', 'E.a'))
  assert.notEqual(tie, -1)
  g.parts.push(newPiece('resistor', 'R', { x: 0, y: 0 }))
  g.wires.splice(tie, 1, ['S.b', 'R.a'], ['R.b', 'E.a'])
  g.parts.find(p => p.id === 'S').closed = true
  const m = measure(g)
  assert.equal(m.kind, 'main')
  assert.deepEqual(m.targets, ['E', 'R'])
  assert.ok(m.metric.current > 0)
})

test('reversing a galvanometer changes its reading and preserves both series loads', () => {
  const g = circuit([['cell', 'E'], ['galvanometer', 'G'], ['resistor', 'R1'], ['resistor', 'R2']], [
    ['E.a', 'G.b'], ['G.a', 'R1.a'], ['R1.b', 'R2.a'], ['R2.b', 'E.b'],
  ])
  const m = measure(g)
  assert.equal(m.kind, 'series')
  assert.deepEqual(m.targets.sort(), ['R1', 'R2'])
  assert.ok(m.metric.signedCurrent < 0)
  assert.equal(m.wires.size, 4)
})

test('disconnected, bypassed and across-supply ammeters are distinguished from a measured load', () => {
  const components = [['cell', 'E'], ['ammeter', 'A'], ['resistor', 'R'], ['switch', 'S']]
  const g = circuit(components, [['E.a', 'A.a'], ['A.b', 'R.a'], ['R.b', 'E.b']])
  const loose = measure({ ...g, wires: g.wires.slice(1) })
  assert.equal(loose.kind, 'disconnected')
  assert.deepEqual(loose.targets, [])
  const dangling = circuit([...components, ['junction', 'J']], [['E.a', 'A.a'], ['A.b', 'J.a'], ['R.b', 'E.b']])
  assert.equal(measure(dangling).kind, 'disconnected')
  g.wires.push(['A.a', 'S.a'], ['A.b', 'S.b'])
  g.parts.find(p => p.id === 'S').closed = true
  assert.equal(measure(g).kind, 'bypassed')
  const across = circuit(components, [['E.a', 'A.a'], ['A.b', 'E.b']])
  assert.equal(measure(across).kind, 'supplyShort')
})

test('a meter between two forks identifies no single load', () => {
  const g = circuit([['ammeter', 'A'], ['resistor', 'R1'], ['resistor', 'R2'], ['lamp', 'L1'], ['lamp', 'L2']], [
    ['R1.b', 'A.a'], ['R2.b', 'A.a'], ['L1.a', 'A.b'], ['L2.a', 'A.b'],
  ])
  const m = measure(g)
  assert.equal(m.kind, 'branch')
  assert.deepEqual(m.targets, [])
})

test('finite-resistance current meters across a battery preserve their simulated readings', () => {
  for (const [kind, params] of [['ammeter', { internalResistance: 2 }], ['galvanometer', { resistance: 2 }]]) {
    const g = circuit([['cell', 'E'], [kind, 'M']], [['E.a', 'M.a'], ['M.b', 'E.b']])
    g.parts[1].params = params
    const m = measure(g)
    assert.equal(m.kind, 'acrossSupply')
    assert.ok(Math.abs(m.metric.current - 1.5) < 0.001)
  }
})
