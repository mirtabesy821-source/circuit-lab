import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const resolver = registerHooks({
  resolve(id, ctx, next) {
    if (
      ctx.parentURL?.includes('/features/experiment/') &&
      id.startsWith('./') &&
      id.endsWith('.js')
    ) {
      return next(id.slice(0, -3) + '.ts', ctx)
    }
    return next(id, ctx)
  },
})
const { compactCircuitLayout, layoutTextbookCircuit } =
  await import('../src/features/experiment/textbookLayout.ts')
const { newPiece, terminals } = await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { routeCircuit } = await import('../src/features/experiment/wireRoute.ts')
resolver.deregister()

// A1 measures the upper lamp. The lower row is S1 then E, with E.a positive.
const photo = {
  title: '图甲',
  checked: false,
  parts: [
    ['lamp', 'L1', 198, 90],
    ['ammeter', 'A1', 278, 90],
    ['lamp', 'L2', 198, 190],
    ['switch', 'S1', 125, 271],
    ['cell', 'E', 198, 291],
  ].map(([kind, id, x, y]) => newPiece(kind, id, { x, y })),
  wires: [
    ['L1.a', 'L2.a'],
    ['L2.a', 'S1.b'],
    ['S1.a', 'E.a'],
    ['L1.b', 'A1.a'],
    ['A1.b', 'L2.b'],
    ['E.b', 'L2.b'],
  ],
}

function connectedPins(graph, original) {
  const groups = []
  const visited = new Set()
  const originalPins = original.parts.flatMap(terminals)
  for (const pin of originalPins) {
    if (visited.has(pin)) continue
    const queue = [pin]
    visited.add(pin)
    for (const start of queue) {
      for (const [a, b] of graph.wires) {
        const end = a === start ? b : b === start ? a : undefined
        if (end && !visited.has(end)) {
          queue.push(end)
          visited.add(end)
        }
      }
    }
    groups.push(queue.filter((p) => originalPins.includes(p)).sort())
  }
  return groups
}

function verifyDrawing(graph) {
  const output = layoutTextbookCircuit(graph)
  assert.notEqual(output, graph)
  assert.deepEqual(connectedPins(output, graph), connectedPins(graph, graph))
  assert.equal(layoutTextbookCircuit(output), output, 'a second layout is a no-op')
  const routed = routeCircuit(output.parts, output.wires, 400)
  assert.equal(routed.crowded, false)
  for (const [i, path] of routed.routes.entries()) {
    assert.equal(path.points.length, 2, 'each textbook lead is a single segment')
    const [a, b] = path.points
    assert.ok(a.x === b.x || a.y === b.y)
    assert.equal(path.full, path.visible, 'the drawing has no crossing gaps')
    const [from, to] = output.wires[i]
    assert.deepEqual(a, routed.pins.get(from))
    assert.deepEqual(b, routed.pins.get(to))
  }
  return output
}

test('the photographed parallel-current exercise keeps the branch meter, open switch and three straight rows', () => {
  for (const wires of [photo.wires, [...photo.wires].reverse().map(([a, b]) => [b, a])]) {
    const graph = verifyDrawing({ ...photo, wires })
    const { L1, L2, A1, S1, E } = Object.fromEntries(graph.parts.map((p) => [p.id, p]))
    assert.equal(L1.y, A1.y)
    assert.equal(L1.x, L2.x)
    assert.ok(A1.x - L1.x >= 135)
    assert.ok(L1.y < L2.y && L2.y < S1.y)
    assert.ok(S1.x < E.x && S1.y === E.y)
    assert.equal(S1.closed, false)
    assert.ok(!inspectCircuit(graph).live.has('L1'))
    const closed = {
      ...graph,
      parts: graph.parts.map((p) => (p.id === 'S1' ? { ...p, closed: true } : p)),
    }
    const result = inspectCircuit(closed)
    assert.ok(['A1', 'L1', 'L2'].every((id) => result.live.has(id)))
    assert.equal(result.meters.get('A1'), '正向偏转')
    const fault = inspectCircuit({
      ...closed,
      parts: closed.parts.map((p) => (p.id === 'L1' ? { ...p, closed: false } : p)),
    })
    assert.ok(!fault.live.has('L1') && fault.live.has('L2'))
    assert.equal(fault.meters.get('A1'), '无电流')
  }
})

test('existing bus and in-line junctions survive a mirrored historical drawing', () => {
  const graph = {
    ...photo,
    parts: [
      ...photo.parts,
      ...['J1', 'J2', 'J3', 'J4', 'JM'].map((id, i) =>
        newPiece('junction', id, { x: 80 + i * 3, y: 120 + i * 16 })
      ),
    ],
    wires: [
      ['S1.b', 'J1.a'],
      ['J1.a', 'J2.a'],
      ['J2.a', 'J3.a'],
      ['J3.a', 'J4.a'],
      ['J4.a', 'L1.a'],
      ['J2.a', 'L2.a'],
      ['L1.b', 'JM.a'],
      ['JM.a', 'A1.b'],
      ['A1.a', 'L2.b'],
      ['L2.b', 'E.b'],
      ['E.a', 'S1.a'],
    ],
  }
  const out = verifyDrawing(graph)
  const closed = {
    ...out,
    parts: out.parts.map((p) => (p.id === 'S1' ? { ...p, closed: true } : p)),
  }
  assert.equal(inspectCircuit(closed).meters.get('A1'), '反向偏转')
})

test('a series loop and three parallel branches receive complete rectangular rails', () => {
  const series = {
    ...photo,
    parts: photo.parts.filter((p) => p.id !== 'L2'),
    wires: [
      ['E.a', 'S1.b'],
      ['S1.a', 'L1.b'],
      ['L1.a', 'A1.a'],
      ['A1.b', 'E.b'],
    ],
  }
  verifyDrawing(series)
  const three = {
    ...photo,
    parts: [...photo.parts, newPiece('lamp', 'L3', { x: 220, y: 240 })],
    wires: [...photo.wires, ['L3.a', 'L1.a'], ['L3.b', 'L2.b']],
  }
  verifyDrawing(three)
})

test('unconnected parts, multiport diagrams and annotated faults retain their wiring', () => {
  for (const graph of [
    { ...photo, wires: photo.wires.slice(1) },
    { ...photo, parts: [...photo.parts, newPiece('rheostat', 'R1', { x: 220, y: 90 })] },
    { ...photo, focus: 'open:S1' },
  ])
    assert.equal(layoutTextbookCircuit(graph), graph)
})

test('a supply return placed on the same bus remains a diagnosable short circuit', () => {
  const graph = {
    ...photo,
    wires: [
      ['L1.a', 'L2.a'],
      ['L1.b', 'A1.a'],
      ['A1.b', 'L2.b'],
      ['E.a', 'L1.a'],
      ['S1.b', 'L2.a'],
      ['E.b', 'S1.a'],
    ],
  }
  assert.equal(layoutTextbookCircuit(graph), graph)
  assert.ok(inspectCircuit(graph).findings.some((f) => f.id === 'switch-short:S1'))
  const closed = {
    ...graph,
    parts: graph.parts.map((p) => (p.id === 'S1' ? { ...p, closed: true } : p)),
  }
  assert.ok(inspectCircuit(closed).findings.some((f) => f.id === 'short:E'))
})

test('a tall AI-drawn parallel current circuit with redundant same-net triangle and swapped supply row snaps to standard three rows', () => {
  const messy = {
    title: '并联电路电流规律（测L1支路）',
    checked: false,
    parts: [
      ['lamp', 'L1', 100, 80],
      ['ammeter', 'A', 240, 80],
      ['lamp', 'L2', 100, 260],
      ['cell', 'E', 115, 920],
      ['switch', 'S', 215, 920],
    ].map(([kind, id, x, y]) => newPiece(kind, id, { x, y })),
    wires: [
      ['L1.a', 'L2.a'],
      ['L1.a', 'S.a'],
      ['L2.a', 'S.a'],
      ['L1.b', 'A.a'],
      ['A.b', 'E.b'],
      ['L2.b', 'E.b'],
      ['E.a', 'S.b'],
    ],
  }
  const arranged = verifyDrawing(messy)
  const { L1, L2, A, S, E } = Object.fromEntries(arranged.parts.map((p) => [p.id, p]))
  assert.equal(L1.y, A.y)
  assert.ok(L1.y < L2.y && L2.y < S.y)
  assert.equal(S.y, E.y)
  assert.ok(S.x < E.x)
  assert.ok(E.y < 320)
})

test('shunt voltmeters across series or parallel lamps align cleanly above the measured component', () => {
  const seriesWithV = {
    title: '串联测压',
    checked: false,
    parts: [
      ['cell', 'E', 120, 280],
      ['switch', 'S', 260, 280],
      ['lamp', 'L1', 140, 90],
      ['lamp', 'L2', 280, 90],
      ['voltmeter', 'V', 200, 170],
    ].map(([kind, id, x, y]) => newPiece(kind, id, { x, y })),
    wires: [
      ['E.a', 'S.b'],
      ['S.a', 'L1.a'],
      ['L1.b', 'L2.a'],
      ['L2.b', 'E.b'],
      ['V.a', 'L1.a'],
      ['V.b', 'L1.b'],
    ],
  }
  const arrangedSeries = verifyDrawing(seriesWithV)
  const sParts = Object.fromEntries(arrangedSeries.parts.map((p) => [p.id, p]))
  assert.equal(sParts.V.x, sParts.L1.x)
  assert.ok(sParts.V.y < sParts.L1.y)
  const sClosed = {
    ...arrangedSeries,
    parts: arrangedSeries.parts.map((p) => (p.id === 'S' ? { ...p, closed: true } : p)),
  }
  assert.equal(inspectCircuit(sClosed).meters.get('V'), '有电压')

  const parallelWithV = {
    title: '并联测压',
    checked: false,
    parts: [
      ...photo.parts,
      newPiece('voltmeter', 'V', { x: 140, y: 140 }),
    ],
    wires: [...photo.wires, ['V.b', 'L1.a'], ['V.a', 'L1.b']],
  }
  const arrangedParallel = verifyDrawing(parallelWithV)
  const pParts = Object.fromEntries(arrangedParallel.parts.map((p) => [p.id, p]))
  assert.equal(pParts.V.x, pParts.L1.x)
  assert.ok(pParts.V.y < pParts.L1.y)
  const pClosed = {
    ...arrangedParallel,
    parts: arrangedParallel.parts.map((p) => (p.id === 'S1' ? { ...p, closed: true } : p)),
  }
  // Preserves the original reversed polarity (V.b -> L1.a, V.a -> L1.b) without altering electrical nets.
  assert.equal(inspectCircuit(pClosed).meters.get('V'), '反向偏转')
})

test('compactCircuitLayout compresses oversized vertical gaps, untangles outer-to-outer bottom pairs and widens narrow gaps', () => {
  const fallback = {
    title: '调光电路',
    checked: false,
    parts: [
      ['lamp', 'L1', 140, 85],
      ['rheostat', 'Rp', 300, 85],
      ['cell', 'E', 115, 950],
      ['switch', 'S', 215, 950],
    ].map(([kind, id, x, y]) => newPiece(kind, id, { x, y })),
    wires: [
      ['S.a', 'L1.a'],
      ['L1.b', 'Rp.a'],
      ['Rp.d', 'E.b'],
      ['E.a', 'S.b'],
    ],
  }
  assert.equal(layoutTextbookCircuit(fallback), fallback)
  const compacted = compactCircuitLayout(fallback)
  assert.notEqual(compacted, fallback)
  assert.equal(compactCircuitLayout(compacted), compacted)
  const { L1, Rp, E, S } = Object.fromEntries(compacted.parts.map((p) => [p.id, p]))
  assert.ok(Math.max(L1.y, Rp.y, E.y, S.y) < 360)
  assert.ok(S.x < E.x)
  assert.ok(E.x - S.x >= 140)
  const routed = routeCircuit(compacted.parts, compacted.wires, 360)
  assert.equal(routed.crowded, false)
})
