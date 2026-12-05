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
const { applyEdits, emptyGraph, newPiece, pairKey, templateWorkspace } =
  await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { routeCircuit, routingSheet } = await import('../src/features/experiment/wireRoute.ts')
const { composeTerminals } = await import('../src/features/experiment/terminalCircuit.ts')
const { describeWireStatus, wireFlowDisplay } = await import('../src/features/experiment/wireStatus.ts')
resolver.deregister()

test('drag preview bends a wire around a component moved into its path', () => {
  const ends = [newPiece('junction', 'J1', { x: 40, y: 100 }), newPiece('junction', 'J2', { x: 360, y: 100 })]
  const wire = [['J1.a', 'J2.a']]
  const preview = (y) => routeCircuit([...ends, newPiece('lamp', 'L', { x: 200, y })], wire, 300, 460, { fast: true }).routes[0]
  assert.equal(preview(210).points.length, 2)
  const detour = preview(100)
  assert.deepEqual(detour.points[0], { x: 40, y: 100 })
  assert.deepEqual(detour.points.at(-1), { x: 360, y: 100 })
  assert.ok(detour.points.some((p) => p.y < 70 || p.y > 124))
})

test('an unrelated wire clears the visible leads of horizontal and rotated lamps', () => {
  const lamp = newPiece('lamp', 'L', { x: 200, y: 150 })
  for (const [part, start, end, axis] of [
    [lamp, { x: 165, y: 55 }, { x: 165, y: 245 }, 'x'],
    [{ ...lamp, rotation: 270 }, { x: 65, y: 180 }, { x: 335, y: 180 }, 'y'],
  ]) {
    const parts = [part, newPiece('junction', 'A', start), newPiece('junction', 'B', end)]
    const across = axis === 'x' ? 'y' : 'x'
    for (const fast of [true, false]) {
      const [wire] = routeCircuit(parts, [['A.a', 'B.a']], 300, 460, { fast }).routes
      assert.ok(wire.points.slice(1).every((b, i) => {
        const a = wire.points[i]
        return a[axis] !== b[axis] || Math.abs(a[axis] - part[axis]) > 38 ||
          Math.min(a[across], b[across]) > part[across] || Math.max(a[across], b[across]) < part[across]
      }))
    }
  }
})

test('moving a part carries the adjoining elbow along its rail without moving the branch tap', () => {
  const parts = [
    newPiece('switch', 'S', { x: 180, y: 90 }),
    newPiece('junction', 'J1', { x: 40, y: 90 }),
    newPiece('junction', 'J2', { x: 40, y: 220 }),
  ]
  const graph = { ...emptyGraph(), parts, wires: [['S.a', 'J1.a'], ['J1.a', 'J2.a']] }
  const moved = applyEdits(graph, [{ op: 'move', id: 'S', x: 200, y: 145 }])
  assert.equal(moved.parts[1].y, 145)
  assert.equal(moved.parts[1].x, 40)
  assert.deepEqual(moved.parts[2], parts[2])
  assert.deepEqual(moved.wires, graph.wires)
  const atTap = applyEdits(graph, [{ op: 'move', id: 'S', x: 200, y: 220 }])
  assert.ok(Math.abs(atTap.parts[1].y - atTap.parts[2].y) >= 10)
  const away = applyEdits(atTap, [{ op: 'move', id: 'S', x: 200, y: 145 }])
  assert.deepEqual(away.parts, moved.parts)
})

test('an unrelated move preserves settled wire detours in the preview', () => {
  const parts = [[40, 150], [400, 150], [220, 48], [220, 275]].map(([x, y], i) =>
    newPiece('junction', 'J' + i, { x, y }))
  const wires = [['J0.a', 'J1.a'], ['J2.a', 'J3.a']]
  const lamp = newPiece('lamp', 'L', { x: 85, y: 255 })
  const settled = routeCircuit([...parts, lamp], wires, 340, 460)
  const preview = routeCircuit([...parts, { ...lamp, x: 95 }], wires, 340, 460, {
    fast: true, settled: settled.routes,
  })
  assert.deepEqual(preview.routes.map((r) => r.visible), settled.routes.map((r) => r.visible))
})

test('sparse preview routes retain their endpoints with bounded obstacle buckets', (t) => {
  const set = t.mock.method(Map.prototype, 'set')
  for (const [start, end] of [[100, 240100], [-240100, -100], [-120000, 120000]]) {
    const parts = [newPiece('junction', 'A', { x: start, y: 80 }), newPiece('junction', 'B', { x: end, y: 80 })]
    const before = set.mock.callCount()
    const preview = routeCircuit(parts, [['A.a', 'B.a']], 200, 460, { fast: true })
    assert.ok(set.mock.callCount() - before < 1500, 'a single lead must not allocate one bucket per 48 units')
    assert.deepEqual(preview.routes[0].points, [{ x: start, y: 80 }, { x: end, y: 80 }])
  }
})

test('drag preview routes changed wires around settled wires regardless of their array order', () => {
  const parts = [[40, 140], [180, 70], [100, 100], [100, 180]].map(([x, y], i) =>
    newPiece('junction', 'J' + i, { x, y }))
  const moved = parts.map((p, i) => i === 1 ? { ...p, y: 140 } : p)
  const horizontal = ['J0.a', 'J1.a'], vertical = ['J2.a', 'J3.a']
  for (const wires of [[horizontal, vertical], [vertical, horizontal]]) {
    const settled = routeCircuit(parts, wires, 280)
    const preview = routeCircuit(moved, wires, 280, 460, { fast: true, settled: settled.routes })
    const fixed = wires.indexOf(vertical)
    assert.deepEqual(preview.routes[fixed].points, settled.routes[fixed].points)
    assert.equal(preview.crowded, false)
    assert.ok(preview.routes.every((r) => r.full === r.visible))
    assert.ok(preview.routes[wires.indexOf(horizontal)].points.some((p) => p.y < 100 || p.y > 180))
  }
})

test('photo option A fits its content sheet with the voltmeter and lamp sharing a short outer return', () => {
  const graph = composeTerminals({
    components: [
      { id: 'L1', kind: 'lamp', row: 0, col: 0 },
      { id: 'V', kind: 'voltmeter', row: 0, col: 2 },
      { id: 'L2', kind: 'lamp', row: 1, col: 2, rotation: 270, flipped: true },
      { id: 'E', kind: 'cell', row: 2, col: 0 },
      { id: 'S', kind: 'switch', row: 2, col: 2 },
    ],
    nets: [['E.a', 'L1.a'], ['L1.b', 'V.a', 'L2.a'], ['V.b', 'L2.b', 'S.b'], ['E.b', 'S.a']],
  }, 'A')
  const { width, height } = routingSheet(graph.parts)
  const { routes } = routeCircuit(graph.parts, graph.wires, height, width)
  let bends = 0
  for (const wire of routes) {
    assert.equal(wire.full, wire.visible, 'the two branches can be drawn without a crossing')
    assert.ok(wire.points.every(p => p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height))
    bends += wire.points.length - 2
  }
  // Two turns for the outer return, one for each of the vertical lamp's leads.
  assert.ok(bends <= 4, 'unexpected detour around the voltmeter branch: ' + bends + ' bends')
})

test('photo-2 rheostat tap to L2.a routes cleanly in <= 3 orthogonal segments with zero crossings', () => {
  const parts = [
    newPiece('junction', 'Jleft0', { x: 30, y: 85 }),
    newPiece('switch', 'S', { x: 135, y: 85 }),
    newPiece('cell', 'E', { x: 325, y: 85 }),
    newPiece('junction', 'Jright0', { x: 430, y: 85 }),
    newPiece('junction', 'Jleft1', { x: 30, y: 183 }),
    newPiece('lamp', 'L1', { x: 135, y: 183 }),
    newPiece('lamp', 'L2', { x: 325, y: 183 }),
    newPiece('junction', 'Jright1', { x: 430, y: 183 }),
    newPiece('rheostat', 'Rp1', { x: 135, y: 315 }),
  ]
  const wires = [
    ['Jleft0.a', 'S.a'],
    ['S.b', 'E.a'],
    ['E.b', 'Jright0.a'],
    ['Jleft0.a', 'Jleft1.a'],
    ['Jright0.a', 'Jright1.a'],
    ['Jleft1.a', 'L1.a'],
    ['L1.b', 'L2.a'],
    ['L2.b', 'Jright1.a'],
    ['Jleft1.a', 'Rp1.a'],
    ['Rp1.d', 'L2.a'],
  ]
  const routed = routeCircuit(parts, wires, 380)
  assert.equal(routed.crowded, false)
  for (const r of routed.routes) {
    assert.equal(r.full, r.visible, 'should have zero wire crossings')
  }
  const tapRoute = routed.routes.at(-1)
  assert.ok(
    tapRoute.points.length <= 4,
    `expected at most 3 segments (4 points), got ${tapRoute.points.length}: ${JSON.stringify(tapRoute.points)}`
  )
})

test('rip-up and reroute eliminates avoidable crossings on multi-loop planar wiring', () => {
  const graph = applyEdits(emptyGraph(), [
    { op: 'add', id: 'E', kind: 'cell', x: 230, y: 310 },
    { op: 'add', id: 'S', kind: 'switch', x: 95, y: 310 },
    { op: 'add', id: 'L1', kind: 'lamp', x: 130, y: 95 },
    { op: 'add', id: 'L2', kind: 'lamp', x: 330, y: 95 },
    { op: 'add', id: 'R1', kind: 'resistor', x: 130, y: 195 },
    { op: 'add', id: 'V', kind: 'voltmeter', x: 330, y: 195 },
    // Crossed order between lower row and upper parts; router should detour without crossing.
    { op: 'connect', from: 'E.a', to: 'L2.b' },
    { op: 'connect', from: 'E.b', to: 'S.a' },
    { op: 'connect', from: 'S.b', to: 'L1.a' },
    { op: 'connect', from: 'L1.b', to: 'L2.a' },
    { op: 'connect', from: 'R1.a', to: 'L1.a' },
    { op: 'connect', from: 'R1.b', to: 'L2.b' },
    { op: 'connect', from: 'V.a', to: 'R1.a' },
    { op: 'connect', from: 'V.b', to: 'R1.b' },
  ])
  const routed = routeCircuit(graph.parts, graph.wires, 380)
  assert.equal(routed.crowded, false)
  for (const r of routed.routes) {
    assert.equal(r.full, r.visible, 'avoidable crossings should be rerouted cleanly')
  }
})

test('describeWireStatus distinguishes live, blocked, idle, short, bypass and changed states', () => {
  const base = applyEdits(emptyGraph(), [
    { op: 'add', id: 'E', kind: 'cell', x: 230, y: 260 },
    { op: 'add', id: 'S', kind: 'switch', x: 120, y: 260 },
    { op: 'add', id: 'L1', kind: 'lamp', x: 135, y: 90 },
    { op: 'add', id: 'L2', kind: 'lamp', x: 325, y: 90 },
    { op: 'connect', from: 'E.a', to: 'S.b' },
    { op: 'connect', from: 'S.a', to: 'L1.a' },
    { op: 'connect', from: 'L1.b', to: 'L2.a' },
    { op: 'connect', from: 'L2.b', to: 'E.b' },
  ])

  // The open return has zero current even outside the probe path.
  const openInspect = inspectCircuit(base)
  const idleStatus = describeWireStatus(['S.a', 'L1.a'], base, openInspect)
  assert.equal(idleStatus.category, 'idle')
  assert.equal(idleStatus.colorName, '橙色虚线')
  assert.deepEqual(wireFlowDisplay(['S.a', 'L1.a'], openInspect), { flowKind: 'zero', arrowDirection: 1 })

  // Closed switch + removed L1: S.a -> L1.a is blocked (orange dashed).
  const closed = applyEdits(base, [{ op: 'set', id: 'S', closed: true }])
  const broken = applyEdits(closed, [{ op: 'set', id: 'L1', closed: false }])
  const brokenInspect = inspectCircuit(broken)
  const blockedStatus = describeWireStatus(['S.a', 'L1.a'], broken, brokenInspect)
  assert.equal(blockedStatus.category, 'blocked')
  assert.equal(blockedStatus.colorName, '橙色虚线')
  assert.match(blockedStatus.summary, /L1/)
  assert.equal(blockedStatus.directionText, undefined)
  const blockedDisplay = wireFlowDisplay(['S.a', 'L1.a'], brokenInspect)
  assert.equal(blockedDisplay.flowKind, 'zero')
  assert.ok(blockedDisplay.arrowDirection)
  assert.equal(blockedDisplay.direction, undefined)

  // Closed switch: normal green current with numeric current & direction.
  const closedInspect = inspectCircuit(closed)
  const liveStatus = describeWireStatus(['S.a', 'L1.a'], closed, closedInspect)
  assert.equal(liveStatus.category, 'live')
  assert.equal(liveStatus.colorName, '绿色')
  assert.match(liveStatus.currentText, /0\.15\s*A/)
  assert.ok(liveStatus.directionText?.includes('→'))

  // Bypass L1: bypass wire marked red ('局部短接') and flagged as changed ('本次修改').
  const bypassed = applyEdits(closed, [{ op: 'connect', from: 'L1.a', to: 'L1.b' }])
  const bypassInspect = inspectCircuit(bypassed)
  const bypassStatus = describeWireStatus(['L1.a', 'L1.b'], bypassed, bypassInspect)
  assert.equal(bypassStatus.category, 'bypass')
  assert.equal(bypassStatus.colorName, '红色')
  assert.equal(bypassStatus.changed, true)
  assert.ok(bypassed.changes?.wires.includes(pairKey('L1.a', 'L1.b')))

  // Direct supply short: red ('电源短路').
  const shorted = applyEdits(closed, [{ op: 'connect', from: 'E.a', to: 'E.b' }])
  const shortInspect = inspectCircuit(shorted)
  const shortStatus = describeWireStatus(['E.a', 'E.b'], shorted, shortInspect)
  assert.equal(shortStatus.category, 'short')
  assert.equal(shortStatus.colorName, '红色')
})

test('zero-current voltmeter branches have dashed leads without a flow direction', () => {
  const main = [['E.a', 'L2.a'], ['L2.b', 'L1.a'], ['L1.b', 'L3.a'], ['L3.b', 'E.b']]
  const leads = [['L2.b', 'J.a'], ['J.a', 'V1.a'], ['V1.b', 'E.b'], ['E.a', 'V2.a'], ['V2.b', 'L3.a']]
  const graph = {
    ...emptyGraph(),
    parts: ['E', 'L1', 'L2', 'L3', 'V1', 'V2', 'J'].map((id, i) =>
      newPiece(({ E: 'cell', V: 'voltmeter', J: 'junction' })[id[0]] ?? 'lamp', id, { x: 80 * i, y: 100 })),
    wires: [...main, ...leads],
  }
  const inspection = inspectCircuit(graph)
  for (const id of ['V1', 'V2']) {
    assert.equal(inspection.metrics.get(id).meterDisplay, '2 V')
  }
  for (const wire of leads) {
    const status = describeWireStatus(wire, graph, inspection)
    assert.equal(status.category, 'voltmeter', wire.join(' — '))
    assert.equal(status.colorName, '橙色虚线')
    assert.equal(status.currentText, '0 A')
    assert.equal(status.directionText, undefined)
    const display = wireFlowDisplay(wire, inspection)
    assert.equal(display.flowKind, 'zero')
    assert.ok(display.arrowDirection)
    assert.equal(display.direction, undefined)
  }
  for (const wire of main) {
    assert.ok(describeWireStatus(wire, graph, inspection).directionText)
  }
  const loaded = { ...graph, parts: graph.parts.map(p =>
    p.id === 'V2' ? { ...p, params: { internalResistance: 1000 } } : p) }
  const loadedInspection = inspectCircuit(loaded)
  for (const wire of leads.slice(-2)) {
    const status = describeWireStatus(wire, loaded, loadedInspection)
    assert.equal(status.category, 'live')
    assert.ok(status.directionText)
  }
})

test('a shared voltmeter lead stays still up to the main circuit tap', () => {
  const graph = {
    ...emptyGraph(),
    parts: ['E', 'L', 'J', 'V1', 'V2'].map((id, i) => newPiece(
      ({ E: 'cell', J: 'junction', L: 'lamp', V: 'voltmeter' })[id[0]], id, { x: 100 * i, y: 100 })),
    wires: [['E.a', 'L.a'], ['L.b', 'E.b'], ['E.a', 'J.a'], ['J.a', 'V1.a'],
      ['J.a', 'V2.a'], ['V1.b', 'E.b'], ['V2.b', 'E.b']],
  }
  const inspection = inspectCircuit(graph)
  assert.equal(describeWireStatus(['E.a', 'J.a'], graph, inspection).category, 'voltmeter')
  assert.equal(describeWireStatus(['E.a', 'L.a'], graph, inspection).category, 'live')
})

test('describeWireStatus maps junction rail wires to schematic terminal labels without exposing Jright/Jleft IDs', () => {
  const parallel = applyEdits(
    templateWorkspace({
      action: 'open_experiment',
      circuit: 'two_lamps_parallel',
      switchPosition: 'main',
    }).graphs[0],
    [{ op: 'set', id: 'S', closed: true }]
  )
  const insp = inspectCircuit(parallel)
  const railStatus = describeWireStatus(['Jright0.a', 'Jright1.a'], parallel, insp)
  assert.doesNotMatch(railStatus.endpointsText, /Jright|接线点/)
  assert.match(railStatus.endpointsText, /E−/)
  assert.match(railStatus.endpointsText, /L1右/)
  if (railStatus.directionText) {
    assert.doesNotMatch(railStatus.directionText, /Jright|接线点/)
  }
})

test('disconnect and remove auto-prune orphaned junctions while newly added standalone junctions stay', () => {
  const parallel = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_parallel',
    switchPosition: 'main',
  }).graphs[0]

  // Remove all wires connected to Jright2 (last row) -> Jright2 must auto-disappear.
  const wiresAtJright2 = parallel.wires.filter((w) => w.includes('Jright2.a'))
  assert.ok(wiresAtJright2.length > 0)
  const afterDisconnect = applyEdits(
    parallel,
    wiresAtJright2.map(([from, to]) => ({ op: 'disconnect', from, to }))
  )
  assert.equal(afterDisconnect.parts.some((p) => p.id === 'Jright2'), false)
  assert.equal(afterDisconnect.changes?.removedParts.includes('Jright2'), false)

  // Removing a load attached to a 2-wire junction then disconnecting the remaining wire removes the junction too.
  const afterRemoveL2 = applyEdits(parallel, [{ op: 'remove', id: 'L2' }])
  const remainingAtJleft2 = afterRemoveL2.wires.filter((w) => w.includes('Jleft2.a'))
  const afterClearJleft2 = applyEdits(
    afterRemoveL2,
    remainingAtJleft2.map(([from, to]) => ({ op: 'disconnect', from, to }))
  )
  assert.equal(afterClearJleft2.parts.some((p) => p.id === 'Jleft2'), false)

  // Manually adding a standalone junction keeps it on the canvas until wired.
  const withNewJunction = applyEdits(afterDisconnect, [
    { op: 'add', kind: 'junction', id: 'J99', x: 200, y: 150 },
  ])
  assert.equal(withNewJunction.parts.some((p) => p.id === 'J99'), true)
})
