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
const { emptyGraph, newPiece } = await import('../src/features/experiment/editorGraph.ts')
const { voltageMeasurement } = await import('../src/features/experiment/meterMeasurement.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
hooks.deregister()

const meter = newPiece('voltmeter', 'V', { x: 0, y: 0 })
const part = (kind, id, opts) => ({ ...newPiece(kind, id, { x: 0, y: 0 }), ...opts })
const circuit = (parts, nets) => ({
  ...emptyGraph(), parts: [meter, ...parts],
  wires: nets.flatMap(([start, ...rest]) => rest.map(pin => [start, pin])),
})

test('option D tracks each meter lead and adds L1 when its series switch closes', () => {
  const sw = part('switch', 'S')
  const g = circuit([part('cell', 'E'), part('lamp', 'L1'), part('lamp', 'L2'), sw, part('junction', 'J')], [
    ['V.a', 'J.a'], ['J.a', 'E.a', 'L1.a', 'L2.a'], ['V.b', 'E.b', 'L2.b', 'S.b'], ['L1.b', 'S.a'],
  ])
  const open = voltageMeasurement(g, meter)
  assert.equal(open.state, 'across')
  assert.deepEqual(open.targetIds, ['L2', 'E'])
  assert.deepEqual(open.seriesGroups, [])
  assert.deepEqual(open.positivePins, new Set(['V.a', 'J.a', 'E.a', 'L1.a', 'L2.a']))
  assert.deepEqual(open.negativePins, new Set(['V.b', 'E.b', 'L2.b', 'S.b']))
  sw.closed = true
  const closed = voltageMeasurement(g, meter)
  assert.deepEqual(closed.targetIds, ['L1', 'L2', 'E'])
  assert.ok(closed.negativePins.has('L1.b'))
  assert.ok(closed.negativePins.has('S.a'))
})

test('reports ordered series spans on each parallel leg, with no inferred series path through a tee', () => {
  const resistors = ['R1', 'R2', 'R3', 'R4'].map(id => part('resistor', id))
  const g = circuit(resistors, [
    ['V.a', 'R1.b', 'R3.a'], ['R1.a', 'R2.a'], ['R3.b', 'R4.a'], ['V.b', 'R2.b', 'R4.b'],
  ])
  assert.deepEqual(voltageMeasurement(g, meter).seriesGroups, [['R1', 'R2'], ['R3', 'R4']])
  g.parts.push(part('resistor', 'Rx'))
  g.wires.push(['Rx.a', 'R3.b'], ['Rx.b', 'R1.a'])
  const bridge = voltageMeasurement(g, meter)
  assert.equal(bridge.state, 'nodes')
  assert.deepEqual(bridge.targetIds, [])
  assert.deepEqual(bridge.seriesGroups, [])
})

test('distinguishes an unconnected lead, two leads on the same node, and reversed polarity', () => {
  const g = circuit([part('resistor', 'R'), part('cell', 'E'), part('junction', 'J')], [
    ['V.a', 'R.a', 'E.b'], ['R.b', 'E.a'], ['V.b', 'J.a'],
  ])
  const disconnected = voltageMeasurement(g, meter)
  assert.equal(disconnected.state, 'disconnected')
  assert.deepEqual(disconnected.missing, ['b'])
  g.wires.push(['J.a', 'R.b'])
  const inspected = inspectCircuit(g)
  const reversed = voltageMeasurement(g, meter, inspected)
  assert.deepEqual(reversed.targetIds, ['R', 'E'])
  assert.ok(reversed.positivePins.has('E.b'))
  assert.equal(inspected.metrics.get('V').signedVoltage, -3)
  g.wires.push(['R.a', 'R.b'])
  const same = voltageMeasurement(g, meter)
  assert.equal(same.state, 'same-node')
  assert.deepEqual(same.positivePins, same.negativePins)
  assert.deepEqual(same.targetIds, [])
})

test('equal potentials in different nodes do not identify a measured component', () => {
  const resistors = ['R1', 'R2', 'R3', 'R4'].map(id => part('resistor', id))
  const g = circuit([...resistors, part('cell', 'E')], [
    ['E.a', 'R1.a', 'R3.a'], ['V.a', 'R1.b', 'R2.a'], ['V.b', 'R3.b', 'R4.a'], ['E.b', 'R2.b', 'R4.b'],
  ])
  const inspection = inspectCircuit(g)
  assert.equal(inspection.metrics.get('V').signedVoltage, 0)
  const measured = voltageMeasurement(g, meter, inspection)
  assert.equal(measured.state, 'nodes')
  assert.deepEqual(measured.targetIds, [])
})

test('a nonideal ammeter and an automatically blown fuse do not short the two probes', () => {
  const ammeter = part('ammeter', 'A')
  const g = circuit([ammeter], [['V.a', 'A.a'], ['V.b', 'A.b']])
  assert.equal(voltageMeasurement(g, meter).state, 'same-node')
  ammeter.params = { internalResistance: 2 }
  assert.deepEqual(voltageMeasurement(g, meter).targetIds, ['A'])
  const blown = circuit([part('fuse', 'F', { params: { maxCurrent: 0.05 } }), part('lamp', 'L'), part('cell', 'E')], [
    ['V.a', 'F.a', 'E.a'], ['V.b', 'F.b', 'L.a'], ['L.b', 'E.b'],
  ])
  const inspected = inspectCircuit(blown)
  assert.equal(inspected.metrics.get('F').operatingState, 'blown')
  assert.deepEqual(voltageMeasurement(blown, meter, inspected).targetIds, ['F'])
})

test('a rheostat is a single target only when used as a two-node component', () => {
  const g = circuit([part('rheostat', 'Rp', { setting: 50 })], [['V.a', 'Rp.a'], ['V.b', 'Rp.c']])
  assert.deepEqual(voltageMeasurement(g, meter).targetIds, ['Rp'])
  g.parts.push(part('cell', 'E'))
  g.wires.push(['E.a', 'Rp.a'], ['E.b', 'Rp.b'])
  assert.deepEqual(voltageMeasurement(g, meter).targetIds, [])
})
