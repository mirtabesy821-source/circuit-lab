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
const { applyEdits, emptyGraph, partInsets, templateWorkspace, terminals } =
  await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { generateSchematicVariants } =
  await import('../src/features/experiment/schematicVariants.ts')
const { routeCircuit } = await import('../src/features/experiment/wireRoute.ts')
const { layoutWireDrag } = await import('../src/features/experiment/dragLayout.ts')
resolver.deregister()

function connectedPinGroups(graph, base) {
  const tracked = base.parts.filter((p) => p.kind !== 'junction').flatMap(terminals)
  const trackedSet = new Set(tracked)
  const adj = new Map()
  for (const p of graph.parts) {
    for (const pin of terminals(p)) {
      adj.set(pin, [])
    }
  }
  for (const [a, b] of graph.wires) {
    adj.get(a)?.push(b)
    adj.get(b)?.push(a)
  }
  const visited = new Set()
  const groups = []
  for (const pin of tracked) {
    if (visited.has(pin)) {
      continue
    }
    const q = [pin]
    visited.add(pin)
    for (const cur of q) {
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt)
          q.push(nxt)
        }
      }
    }
    groups.push(q.filter((x) => trackedSet.has(x)).sort().join(','))
  }
  return groups.sort()
}

const FORBIDDEN_VARIANT_IDS = new Set(['vertical_flip', 'zigzag_loop', 'side_wrap_branch'])

function assertNoHairpinsOrExtremeDetours(points, variantId) {
  const segments = points.slice(1).map((b, i) => ({ a: points[i], b }))
  assert.ok(segments.length <= 4, `variant ${variantId} has ${segments.length} segments (> 4)`)
  for (let i = 0; i <= segments.length - 3; i++) {
    const s0 = segments[i]
    const s1 = segments[i + 1]
    const s2 = segments[i + 2]
    const dx0 = s0.b.x - s0.a.x
    const dy0 = s0.b.y - s0.a.y
    const dx2 = s2.b.x - s2.a.x
    const dy2 = s2.b.y - s2.a.y
    const len1 = Math.abs(s1.b.x - s1.a.x) + Math.abs(s1.b.y - s1.a.y)
    const isHairpin =
      ((dx0 !== 0 && dx2 !== 0 && dx0 * dx2 < 0) || (dy0 !== 0 && dy2 !== 0 && dy0 * dy2 < 0)) &&
      len1 <= 36
    assert.equal(isHairpin, false, `variant ${variantId} has a hairpin U-turn`)
  }
  if (points.length >= 2) {
    const first = points[0]
    const last = points[points.length - 1]
    const direct = Math.abs(last.x - first.x) + Math.abs(last.y - first.y)
    const totalLen = segments.reduce(
      (sum, s) => sum + Math.abs(s.b.x - s.a.x) + Math.abs(s.b.y - s.a.y),
      0
    )
    if (direct >= 40) {
      assert.ok(
        totalLen <= direct * 2.5 + 110,
        `variant ${variantId} has an excessive detour (${totalLen} vs direct ${direct})`
      )
    }
  }
}

function assertVariantsValid(graph, minCount, maxCount = 4) {
  const closedGraph = {
    ...graph,
    parts: graph.parts.map((p) => (p.kind === 'switch' ? { ...p, closed: true } : p)),
  }
  const variants = generateSchematicVariants(closedGraph)
  assert.ok(
    variants.length >= minCount,
    `expected >= ${minCount} variants for ${closedGraph.title}, got ${variants.length}`
  )
  assert.ok(
    variants.length <= maxCount,
    `expected <= ${maxCount} variants for ${closedGraph.title}, got ${variants.length}`
  )
  const baseGroups = connectedPinGroups(closedGraph, closedGraph)
  const baseInspect = inspectCircuit(closedGraph)
  for (const v of variants) {
    assert.equal(
      FORBIDDEN_VARIANT_IDS.has(v.id),
      false,
      `variant ${v.id} should not be generated`
    )
    assert.deepEqual(
      connectedPinGroups(v.graph, closedGraph),
      baseGroups,
      `variant ${v.id} changed electrical connectivity`
    )
    const insp = inspectCircuit(v.graph)
    const liveParts = (set) => [...set].filter((id) => !id.includes('|')).sort()
    assert.deepEqual(
      liveParts(insp.live),
      liveParts(baseInspect.live),
      `variant ${v.id} changed live parts`
    )
    assert.deepEqual(
      Object.fromEntries(insp.meters),
      Object.fromEntries(baseInspect.meters),
      `variant ${v.id} changed meter readings`
    )
    const h = Math.max(
      320,
      ...v.graph.parts.map((p) => p.y + partInsets(p.kind, p.rotation).bottom)
    )
    const w = Math.max(
      460,
      ...v.graph.parts.map((p) => p.x + partInsets(p.kind, p.rotation).right)
    )
    const routed = routeCircuit(v.graph.parts, v.graph.wires, h, w)
    assert.equal(routed.crowded, false, `variant ${v.id} is crowded`)
    for (const r of routed.routes) {
      assert.equal(r.full, r.visible, `variant ${v.id} has a wire crossing`)
      if (v.id !== 'standard') {
        assertNoHairpinsOrExtremeDetours(r.points, v.id)
      }
    }
  }
  return variants
}

test('series and parallel classroom circuits generate multiple crossing-free equivalent variants', () => {
  const series = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_series',
    switchPosition: 'main',
  }).graphs[0]
  const seriesVariants = assertVariantsValid(series, 3)
  assert.ok(seriesVariants.some((v) => v.id === 'perimeter_loop'))

  const parallelMain = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_parallel',
    switchPosition: 'main',
  }).graphs[0]
  const parallelVariants = assertVariantsValid(parallelMain, 3)
  assert.ok(parallelVariants.some((v) => v.id === 'center_supply'))
  assert.ok(parallelVariants.some((v) => v.id === 'vertical_branches'))

  const parallelBranches = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_parallel',
    switchPosition: 'main_and_branches',
  }).graphs[0]
  assertVariantsValid(parallelBranches, 3)

  const parallelCurrent = templateWorkspace({
    action: 'open_experiment',
    circuit: 'parallel_current_measurement',
    meterPosition: 'branch1',
  }).graphs[0]
  assertVariantsValid(parallelCurrent, 3)
})

test('shunt voltmeter and rheostat circuits also produce crossing-free equivalent variants', () => {
  const seriesWithV = applyEdits(emptyGraph(), [
    { op: 'add', id: 'E', kind: 'cell', x: 120, y: 280 },
    { op: 'add', id: 'S', kind: 'switch', x: 280, y: 280 },
    { op: 'add', id: 'L1', kind: 'lamp', x: 140, y: 95 },
    { op: 'add', id: 'L2', kind: 'lamp', x: 280, y: 95 },
    { op: 'add', id: 'V', kind: 'voltmeter', x: 140, y: 27 },
    { op: 'connect', from: 'E.a', to: 'S.b' },
    { op: 'connect', from: 'S.a', to: 'L1.a' },
    { op: 'connect', from: 'L1.b', to: 'L2.a' },
    { op: 'connect', from: 'L2.b', to: 'E.b' },
    { op: 'connect', from: 'V.a', to: 'L1.a' },
    { op: 'connect', from: 'V.b', to: 'L1.b' },
  ])
  assertVariantsValid(seriesWithV, 2)

  const withRheostat = applyEdits(emptyGraph(), [
    { op: 'add', id: 'E', kind: 'cell', x: 320, y: 85 },
    { op: 'add', id: 'S', kind: 'switch', x: 140, y: 85 },
    { op: 'add', id: 'L1', kind: 'lamp', x: 140, y: 185 },
    { op: 'add', id: 'L2', kind: 'lamp', x: 320, y: 185 },
    { op: 'add', id: 'Rp1', kind: 'rheostat', x: 140, y: 310 },
    { op: 'connect', from: 'S.b', to: 'E.a' },
    { op: 'connect', from: 'S.a', to: 'L1.a' },
    { op: 'connect', from: 'L1.b', to: 'L2.a' },
    { op: 'connect', from: 'L2.b', to: 'E.b' },
    { op: 'connect', from: 'Rp1.a', to: 'L1.a' },
    { op: 'connect', from: 'Rp1.d', to: 'L2.a' },
  ])
  assertVariantsValid(withRheostat, 2)
})

test('edited appliance + lamp + switch parallel circuit yields curated clean variants with zero hairpins', () => {
  const mixedAppliance = applyEdits(emptyGraph(), [
    { op: 'add', id: 'D1', kind: 'microwave', x: 180, y: 85 },
    { op: 'add', id: 'E', kind: 'cell', x: 230, y: 183 },
    { op: 'add', id: 'L1', kind: 'lamp', x: 140, y: 281 },
    { op: 'add', id: 'S', kind: 'switch', x: 320, y: 281 },
    { op: 'add', id: 'Jleft0', kind: 'junction', x: 30, y: 85 },
    { op: 'add', id: 'Jright0', kind: 'junction', x: 430, y: 85 },
    { op: 'add', id: 'Jleft1', kind: 'junction', x: 30, y: 281 },
    { op: 'add', id: 'Jright1', kind: 'junction', x: 430, y: 281 },
    { op: 'connect', from: 'Jleft0.a', to: 'D1.a' },
    { op: 'connect', from: 'D1.b', to: 'Jright0.a' },
    { op: 'connect', from: 'Jleft0.a', to: 'E.a' },
    { op: 'connect', from: 'E.b', to: 'Jright0.a' },
    { op: 'connect', from: 'Jleft0.a', to: 'Jleft1.a' },
    { op: 'connect', from: 'Jright0.a', to: 'Jright1.a' },
    { op: 'connect', from: 'Jleft1.a', to: 'L1.a' },
    { op: 'connect', from: 'L1.b', to: 'S.a' },
    { op: 'connect', from: 'S.b', to: 'Jright1.a' },
  ])
  const variants = assertVariantsValid(mixedAppliance, 3, 4)
  assert.ok(variants.every((v) => !FORBIDDEN_VARIANT_IDS.has(v.id)))
})

function inlineBridgeCircuit() {
  return applyEdits(emptyGraph('三灯一字跨线并联'), [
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
  ])
}

for (const [width, initialHeight, bottomRow] of [[560, 420, 344], [629, 366, 320]]) {
  test('dragging lamps out of the hand-drawn row keeps parallel branches readable at width ' + width, () => {
    const original = inlineBridgeCircuit()
    let graph = original
    let height = initialHeight
    for (const [id, x, y] of [['L3', 161, 137], ['L2', 312, 245], ['L1', 243, bottomRow]]) {
      const before = graph
      const moved = { ...before.parts.find(p => p.id === id), x, y }
      const previous = routeCircuit(graph.parts, graph.wires, height, width)
      height = Math.max(height, y + partInsets(moved.kind).bottom + 16)
      graph = { ...graph, parts: layoutWireDrag(graph.parts, graph.wires, moved, height, width, { previous }) }
      assert.deepEqual(graph.parts.map(p => p.id), original.parts.map(p => p.id))
      for (const part of graph.parts.filter(p => p.kind !== 'junction')) {
        const previous = before.parts.find(p => p.id === part.id)
        assert.deepEqual(part, part.id === id ? moved : previous)
      }
      const routed = routeCircuit(graph.parts, graph.wires, height, width)
      assert.equal(routed.crowded, false, id + ' leaves overlapping wires or an obstructed route')
      assert.ok(routed.routes.every(r => r.full === r.visible), id + ' leaves crossing wires')
      const bends = routed.routes.reduce((sum, r) => sum + r.points.length - 2, 0)
      assert.ok(bends <= 12, id + ' leaves ' + bends + ' bends in the three-lamp drawing')
    }
  })
}

test('nudging a lamp in a saved tangled drawing releases its old wire corners', () => {
  const graph = applyEdits(inlineBridgeCircuit(), [
    { op: 'move', id: 'L3', x: 161, y: 137 },
    { op: 'move', id: 'L2', x: 312, y: 245 },
    { op: 'move', id: 'L1', x: 243, y: 320 },
  ])
  const previous = routeCircuit(graph.parts, graph.wires, 420, 560)
  assert.ok(previous.crowded)
  const lamp = graph.parts.find(p => p.id === 'L1')
  const parts = layoutWireDrag(graph.parts, graph.wires, { ...lamp, x: 252 }, 420, 560, { previous })
  const routed = routeCircuit(parts, graph.wires, 420, 560)
  assert.equal(routed.crowded, false)
  assert.ok(routed.routes.every(r => r.full === r.visible))
  assert.deepEqual(connectedPinGroups({ ...graph, parts }, graph), connectedPinGroups(graph, graph))
})

test('a manually dragged junction follows the pointer without moving neighboring components or taps', () => {
  const { parts, wires } = inlineBridgeCircuit()
  const tap = parts.find(p => p.id === 'J12')
  const moved = { ...tap, x: 183, y: 245 }
  const expected = parts.map(p => p === tap ? moved : p)
  for (const preview of [true, false]) {
    assert.deepEqual(layoutWireDrag(parts, wires, moved, 420, 560, { preview }), expected)
  }
})

test('moving one of many parallel loads keeps the two shared terminal blocks in place', () => {
  const graph = applyEdits(emptyGraph(), [
    { op: 'add', id: 'A', kind: 'junction', x: 30, y: 150 },
    { op: 'add', id: 'B', kind: 'junction', x: 430, y: 150 },
    ...Array.from({ length: 12 }, (_, i) => [
      { op: 'add', id: 'L' + i, kind: 'lamp', x: 230, y: 85 + 75 * i },
      { op: 'connect', from: 'L' + i + '.a', to: 'A.a' },
      { op: 'connect', from: 'L' + i + '.b', to: 'B.a' },
    ]).flat(),
  ])
  const moved = { ...graph.parts.find(p => p.id === 'L0'), x: 260, y: 130 }
  const expected = graph.parts.map(p => p.id === moved.id ? moved : p)
  for (const preview of [true, false]) {
    assert.deepEqual(layoutWireDrag(graph.parts, graph.wires, moved, 1000, 460, { preview }), expected)
  }
})

test('the two three-way junctions follow the middle lamp when its branch changes row', () => {
  const graph = applyEdits(emptyGraph(), [
    { op: 'add', id: 'A', kind: 'junction', x: 95, y: 155 },
    { op: 'add', id: 'B', kind: 'junction', x: 325, y: 155 },
    ...[75, 155, 310].flatMap((y, i) => [
      { op: 'add', id: 'L' + i, kind: 'lamp', x: 210, y },
      { op: 'connect', from: 'L' + i + '.a', to: 'A.a' },
      { op: 'connect', from: 'L' + i + '.b', to: 'B.a' },
    ]),
  ])
  const moved = { ...graph.parts.find(p => p.id === 'L1'), x: 230, y: 230 }
  const previous = routeCircuit(graph.parts, graph.wires, 400, 460)
  for (const preview of [true, false]) {
    const parts = layoutWireDrag(graph.parts, graph.wires, moved, 400, 460, { preview, previous })
    const dots = parts.filter(p => p.kind === 'junction')
    assert.deepEqual(dots.map(p => p.y), [230, 230])
    const routed = routeCircuit(parts, graph.wires, 400, 460)
    assert.equal(routed.crowded, false)
    assert.ok(routed.routes.every(r => r.full === r.visible))
    assert.deepEqual(connectedPinGroups({ ...graph, parts }, graph), connectedPinGroups(graph, graph))
  }
})

test('dragging a lamp in a saved three-lamp drawing releases branch dots behind wire elbows', () => {
  const graph = applyEdits(emptyGraph(), [
    ...[
      ['cell', 'E', 570, 66], ['switch', 'S', 358, 119],
      ['lamp', 'L1', 140, 213], ['lamp', 'L2', 104, 327], ['lamp', 'L3', 445, 72],
      ['junction', 'A', 56, 201], ['junction', 'B', 358, 276],
      ['junction', 'C', 58, 66], ['junction', 'D', 390, 260],
    ].map(([kind, id, x, y]) => ({ op: 'add', kind, id, x, y })),
    ...[
      ['A.a', 'C.a'], ['C.a', 'E.a'], ['A.a', 'L1.a'], ['A.a', 'L3.b'],
      ['B.a', 'L2.b'], ['B.a', 'S.b'], ['B.a', 'D.a'], ['D.a', 'L3.a'],
      ['S.a', 'E.b'], ['L1.b', 'L2.a'],
    ].map(([from, to]) => ({ op: 'connect', from, to })),
  ])
  const moved = { ...graph.parts.find(p => p.id === 'L3'), x: 435, y: 79 }
  const fixed = graph.parts.map(p => p.id === moved.id ? moved : p)
  const previous = routeCircuit(graph.parts, graph.wires, 415, 650)
  const bends = ({ routes }) => routes.reduce((n, r) => n + r.points.length - 2, 0)
  for (const preview of [true, false]) {
    const parts = layoutWireDrag(graph.parts, graph.wires, moved, 415, 650, { preview, previous })
    for (const id of ['A', 'B']) {
      assert.notDeepEqual(parts.find(p => p.id === id), fixed.find(p => p.id === id))
    }
    const options = preview ? { fast: true, settled: previous.routes } : undefined
    const routed = routeCircuit(parts, graph.wires, 415, 650, options)
    assert.equal(routed.crowded, false)
    assert.ok(bends(routed) < bends(routeCircuit(fixed, graph.wires, 415, 650, options)))
    if (!preview) {
      assert.ok(routed.routes.every(r => r.full === r.visible))
    }
    assert.deepEqual(parts.filter(p => p.kind !== 'junction'), fixed.filter(p => p.kind !== 'junction'))
    assert.deepEqual(connectedPinGroups({ ...graph, parts }, graph), connectedPinGroups(graph, graph))
  }
})

test('inline bridge-wire three-lamp parallel diagram keeps original first and offers standard layered variant', () => {
  const inlineBridgeParallel = inlineBridgeCircuit()
  const variants = assertVariantsValid(inlineBridgeParallel, 4, 5)
  assert.equal(variants[0].id, 'standard')
  assert.equal(variants[0].label, '原图画法')
  assert.equal(variants[1].id, 'textbook_clean')
  assert.equal(variants[1].label, '标准分层画法')

  const layered = Object.fromEntries(variants[1].graph.parts.map((p) => [p.id, p]))
  assert.equal(new Set([layered.L1.y, layered.L2.y, layered.L3.y]).size, 3)
  assert.ok(layered.S.y > layered.L1.y && layered.S.y > layered.L2.y && layered.S.y > layered.L3.y)
  assert.equal(layered.S.y, layered.E.y)
})
