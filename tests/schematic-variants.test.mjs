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

function assertVariantsValid(graph, minCount) {
  const closedGraph = {
    ...graph,
    parts: graph.parts.map((p) => (p.kind === 'switch' ? { ...p, closed: true } : p)),
  }
  const variants = generateSchematicVariants(closedGraph)
  assert.ok(
    variants.length >= minCount,
    `expected >= ${minCount} variants for ${closedGraph.title}, got ${variants.length}`
  )
  const baseGroups = connectedPinGroups(closedGraph, closedGraph)
  const baseInspect = inspectCircuit(closedGraph)
  for (const v of variants) {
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
