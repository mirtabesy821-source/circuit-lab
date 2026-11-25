import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

// Node 直接执行 TS 源码时，复用前端构建对本地 .js 导入的解析方式。
const resolver = registerHooks({
  resolve(id, context, next) {
    if (
      context.parentURL?.includes('/features/experiment/') &&
      /^\.\/(board|contract|editorGraph|teachingParts)\.js$/.test(id)
    ) {
      return next(id.replace(/\.js$/, '.ts'), context)
    }
    return next(id, context)
  },
})
const { applyEdits, emptyGraph, templateWorkspace } =
  await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { routeCircuit } = await import('../src/features/experiment/wireRoute.ts')
resolver.deregister()

const connect = (from, to) => ({ op: 'connect', from, to })
const set = (id, closed) => ({ op: 'set', id, closed })
const template = (circuit, switchPosition = 'main') =>
  templateWorkspace({ action: 'open_experiment', circuit, switchPosition }).graphs[0]

// Judge actual exported polylines, independently of the router's own collision score.
function assertSeparate(routes, wires, pins) {
  for (const [i, r] of routes.entries()) {
    assert.deepEqual(r.points[0], pins.get(wires[i][0]))
    assert.deepEqual(r.points.at(-1), pins.get(wires[i][1]))
    assert.equal(r.full, r.visible, 'unnecessary crossing gap')
    for (let j = 0; j < i; j++)
      for (let k = 1; k < r.points.length; k++)
        for (let l = 1; l < routes[j].points.length; l++) {
          const [a, b] = r.points.slice(k - 1, k + 1),
            [c, d] = routes[j].points.slice(l - 1, l + 1)
          const left = Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)),
            right = Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x))
          const top = Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)),
            bottom = Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y))
          if (left <= right && top <= bottom) {
            assert.ok(
              left === right &&
                top === bottom &&
                wires[i].some(
                  (pin) =>
                    wires[j].includes(pin) && pins.get(pin).x === left && pins.get(pin).y === top
                ),
              'wires touch away from a common terminal'
            )
          }
        }
  }
}

test('the photographed one-lamp loop has zero intersections for every insertion order and switching state', () => {
  const graph = applyEdits(emptyGraph(), [
    { op: 'add', id: 'E1', kind: 'cell', x: 70, y: 85 },
    { op: 'add', id: 'S1', kind: 'switch', x: 322, y: 85 },
    { op: 'add', id: 'L1', kind: 'lamp', x: 402, y: 202 },
    connect('E1.b', 'S1.a'),
    connect('S1.b', 'L1.a'),
    connect('L1.b', 'E1.a'),
  ])
  for (const order of [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ]) {
    const wires = order.map((i) => graph.wires[i])
    const result = routeCircuit(graph.parts, wires, 310)
    assert.equal(result.crowded, false)
    assertSeparate(result.routes, wires, result.pins)
  }
  const closed = applyEdits(graph, [set('S1', true)])
  assert.ok(inspectCircuit(closed).live.has('L1'))
  assert.deepEqual(
    routeCircuit(graph.parts, graph.wires, 310),
    routeCircuit(closed.parts, closed.wires, 310)
  )
})

test('classroom branch templates keep buses, junctions and loops unambiguous', () => {
  for (const g of [
    template('two_lamps_series'),
    template('two_lamps_parallel', 'main_and_branches'),
    templateWorkspace({
      action: 'open_appliance_circuit',
      appliances: ['microwave', 'fridge', 'tv', 'fan'],
    }).graphs[0],
  ]) {
    const res = routeCircuit(g.parts, g.wires, Math.max(310, ...g.parts.map((p) => p.y + 85)))
    assert.equal(res.crowded, false)
    assertSeparate(res.routes, g.wires, res.pins)
  }
})

test('a nonplanar network shows a break at an unrelated crossing and preserves every electrical connection', () => {
  const parts = ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => ({
    id,
    kind: 'junction',
    name: id,
    x: i < 3 ? 90 : 365,
    y: 85 + (i % 3) * 92,
    closed: true,
  }))
  const wires = parts
    .slice(0, 3)
    .flatMap((a) => parts.slice(3).map((b) => [a.id + '.a', b.id + '.a']))
  const res = routeCircuit(parts, wires, 360)
  assert.ok(res.routes.some((r) => r.visible !== r.full))
  assert.equal(res.crowded, false)
  res.routes.forEach((r, i) => {
    assert.deepEqual(r.points[0], res.pins.get(wires[i][0]))
    assert.deepEqual(r.points.at(-1), res.pins.get(wires[i][1]))
  })
})

const assemble = (entries, wires) =>
  applyEdits(emptyGraph(), [
    ...entries.map(([kind, id], i) => ({
      op: 'add',
      id,
      kind,
      x: 100 + 210 * (i % 2),
      y: 85 + 100 * Math.floor(i / 2),
    })),
    ...wires.map(([a, b]) => connect(a, b)),
  ])

test('both classroom switches select an actual throw in all four combinations', () => {
  const g = assemble(
    [
      ['cell', 'E'],
      ['changeover', 'S1'],
      ['changeover', 'S2'],
      ['lamp', 'L'],
    ],
    [
      ['E.a', 'S1.a'],
      ['S1.b', 'S2.b'],
      ['S1.c', 'S2.c'],
      ['S2.a', 'L.a'],
      ['L.b', 'E.b'],
    ]
  )
  for (const a of [true, false])
    for (const b of [true, false]) {
      const result = inspectCircuit(applyEdits(g, [set('S1', a), set('S2', b)]))
      assert.equal(result.live.has('L'), a === b)
      assert.ok(
        !result.findings.some((f) => f.id.startsWith('short:') || f.id.startsWith('isolated:'))
      )
    }
})

test('measurement diagrams distinguish an ammeter across a supply and never fabricate readings', () => {
  const g = assemble(
    [
      ['cell', 'E'],
      ['switch', 'S'],
      ['ammeter', 'A'],
      ['resistor', 'R'],
      ['voltmeter', 'V'],
    ],
    [
      ['E.a', 'S.a'],
      ['S.b', 'A.a'],
      ['A.b', 'R.a'],
      ['R.b', 'E.b'],
      ['V.a', 'R.a'],
      ['V.b', 'R.b'],
    ]
  )
  assert.deepEqual(inspectCircuit(g).findings, [])
  assert.equal(inspectCircuit(g).live.size, 0)
  assert.ok(
    inspectCircuit(applyEdits(g, [set('S', true), connect('A.b', 'E.b')])).findings.some(
      (f) => f.id === 'meter-short:A'
    )
  )
})

test('textbook volt-ampere templates preserve meter polarity, branch geometry and editable wiring', () => {
  for (const connection of ['external', 'internal']) {
    const [g] = templateWorkspace({
      action: 'open_experiment',
      circuit: 'voltmeter_ammeter_resistance',
      connection,
    }).graphs
    assert.match(g.title, connection === 'external' ? /外接/ : /内接/)
    assert.equal(g.parts.find((p) => p.kind === 'switch').closed, false)
    const net = (start) => {
      const reached = new Set([start])
      for (const pin of reached) {
        for (const [a, b] of g.wires) {
          if (a === pin) {
            reached.add(b)
          }
          if (b === pin) {
            reached.add(a)
          }
        }
      }
      return reached
    }
    assert.ok(net('E.a').has('A.a') && net('A.b').has('R.a'))
    assert.ok(net('R.b').has('Rp.a') && net('R.b').has('V.b'))
    assert.ok(net('Rp.d').has('S.b') && net('S.a').has('E.b'))
    assert.equal(net('Rp.b').size, 1)
    assert.equal(net('Rp.c').size, 1)
    assert.equal(net('V.a').has('R.a'), connection === 'external')
    assert.equal(net('V.a').has('A.a'), connection === 'internal')
    const closed = applyEdits(g, [set('S', true)])
    const checked = inspectCircuit(closed)
    assert.deepEqual(checked.findings, [])
    assert.equal(checked.live.size, 0)

    const { A, E, R, Rp, S, V } = Object.fromEntries(g.parts.map((p) => [p.id, p]))
    assert.ok(A.x < R.x && R.x < Rp.x && E.x < S.x)
    assert.ok(V.y < R.y && R.y < A.y && A.y < E.y)
    assert.equal(V.x, R.x)
    assert.equal(R.y, Rp.y)
    assert.equal(E.y, S.y)
    const { routes, pins, crowded } = routeCircuit(g.parts, g.wires, E.y + 65)
    assert.equal(pins.get('A.a').x, pins.get('A.b').x)
    assert.ok(pins.get('A.a').y > pins.get('A.b').y)
    assert.equal(pins.get('Rp.d').y, V.y)
    const terminals = [...pins]
    for (const [i, [pin, a]] of terminals.entries()) {
      for (const [other, b] of terminals.slice(i + 1)) {
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 32, pin + ' too close to ' + other)
      }
    }
    const branchPins = [...new Set(g.wires.flat())].filter(
      (pin) => g.wires.filter((wire) => wire.includes(pin)).length >= 3
    )
    assert.deepEqual(branchPins.sort(), connection === 'external' ? ['J1.a', 'J2.a'] : ['J2.a', 'J3.a'])
    assert.equal(crowded, false)
    assert.ok(routes.every((route) => route.points.length === 2))
    assertSeparate(routes, g.wires, pins)
    const [from, to] = g.wires.find((wire) => wire.includes('V.b'))
    const disconnected = applyEdits(g, [{ op: 'disconnect', from, to }])
    assert.ok(inspectCircuit(disconnected).findings.some((finding) => finding.id === 'loose:V.b'))
  }
})

test('a transformer has four unique ports, and an independent relay coil still needs both terminals', () => {
  const t = assemble(
    [
      ['ac', 'E'],
      ['transformer', 'T'],
      ['lamp', 'L'],
    ],
    [
      ['E.a', 'T.a'],
      ['E.b', 'T.b'],
      ['T.c', 'L.a'],
      ['T.d', 'L.b'],
    ]
  )
  assert.deepEqual(inspectCircuit(t).findings, [])
  const { pins } = routeCircuit(t.parts, t.wires, 350)
  assert.equal(new Set('abcd'.split('').map((p) => JSON.stringify(pins.get('T.' + p)))).size, 4)
  assert.throws(() => applyEdits(t, [connect('T.e', 'L.a')]))
  const g = assemble(
    [
      ['cell', 'E1'],
      ['cell', 'E2'],
      ['relay', 'K'],
      ['lamp', 'L'],
    ],
    [
      ['E1.a', 'K.a'],
      ['E2.a', 'K.c'],
      ['K.e', 'L.a'],
      ['L.b', 'E2.b'],
    ]
  )
  assert.ok(inspectCircuit(g).findings.some((f) => f.pin === 'K.b'))
  assert.deepEqual(inspectCircuit(applyEdits(g, [connect('E1.b', 'K.b')])).findings, [])
})

test('a manual open return receives an exact, verified repair and unchanged components stay in place', () => {
  const graph = applyEdits(emptyGraph(), [
    ...[
      ['cell', 'E1'],
      ['switch', 'S1'],
      ['lamp', 'L1'],
    ].map(([kind, id], i) => ({ op: 'add', id, kind, x: 100 + 100 * i, y: 110 })),
    connect('E1.a', 'S1.a'),
    connect('S1.b', 'L1.a'),
    set('S1', true),
  ])
  const result = inspectCircuit(graph)
  assert.deepEqual(result.findings.map((f) => f.pin).sort(), ['E1.b', 'L1.b'])
  assert.match(result.findings[0].correction, /E1\.b 与 L1\.b/)
  assert.equal(result.live.has('L1'), false)
  const fixed = applyEdits(graph, [connect('L1.b', 'E1.b')])
  assert.equal(fixed.parts, graph.parts)
  assert.deepEqual(inspectCircuit(fixed).findings, [])
  assert.equal(inspectCircuit(fixed).live.has('L1'), true)
  assert.equal(graph.wires.length, 2)
})

test('a bypassed lamp stays dark and the other series lamp lights, while a supply short stops both', () => {
  const graph = applyEdits(template('two_lamps_series'), [set('S', true), connect('L1.a', 'L1.b')])
  const { findings, live } = inspectCircuit(graph)
  assert.ok(findings.some((f) => f.id === 'bypass:L1'))
  assert.equal(live.has('L1'), false)
  assert.equal(live.has('L2'), true)
  const short = inspectCircuit(applyEdits(graph, [connect('E.a', 'E.b')]))
  assert.equal(short.findings[0].id, 'short:E')
  assert.equal(short.live.size, 0)
})

test('opening one branch in a healthy parallel circuit preserves the other and its lamp', () => {
  const graph = template('two_lamps_parallel', 'branches')
  const working = inspectCircuit(applyEdits(graph, [set('S1', true)]))
  assert.deepEqual(working.findings, [])
  assert.ok(working.live.has('L1'))
  assert.equal(working.live.has('L2'), false)
})

test('invalid batches leave the student diagram intact and removing a part removes its wires', () => {
  const initial = template('two_lamps_series'),
    before = structuredClone(initial)
  assert.throws(() => applyEdits(initial, [set('S', true), connect('L2.missing', 'E.a')]))
  assert.throws(() => applyEdits(initial, [{ op: 'add', kind: 'lamp', x: 150, y: 145 }]))
  const [a, b] = initial.wires[0]
  assert.throws(() => applyEdits(initial, [connect(b, a)]))
  assert.deepEqual(initial, before)
  const changed = applyEdits(initial, [{ op: 'remove', id: 'L2' }])
  assert.equal(
    changed.wires.flat().some((pin) => pin.startsWith('L2.')),
    false
  )
})

test('a six-junction loop can detour around aligned terminals with no crossing', () => {
  const parts = [[260,270],[110,230],[260,190],[210,70],[260,230],[260,110]]
    .map(([x,y], i) => ({ id: 'J' + i, kind: 'junction', name: '', x, y, closed: true }))
  const wires = parts.map((p,i) => [p.id + '.a', parts[(i + 1) % parts.length].id + '.a'])
  const { routes, pins, crowded } = routeCircuit(parts, wires, 330)
  assert.equal(crowded, false)
  assertSeparate(routes, wires, pins)
})

test('a curved physical lead anchors at the same pins and follows conventional DC current', () => {
  const parts = [['cell', 'E'], ['lamp', 'L']]
  const wires = [['L.a','E.a'], ['L.b','E.b']]
  const graph = assemble(parts, wires)
  const directions = inspectCircuit(graph).directions
  assert.equal(directions.get('E.a|L.a'), -1)
  assert.equal(directions.get('E.b|L.b'), 1)
  const { routes } = routeCircuit(graph.parts, graph.wires, 240)
  for (const route of routes) {
    const [a,b] = [route.points[0], route.points.at(-1)]
    assert.ok(route.lead.d.startsWith('M' + a.x + ' ' + a.y + ' Q'))
    assert.ok(route.lead.d.endsWith(' ' + b.x + ' ' + b.y))
    assert.ok(route.lead.arrow && route.arrow)
  }
  assert.equal(inspectCircuit(applyEdits(graph, [set('L', false)])).directions.size, 0)
  assert.equal(inspectCircuit(applyEdits(graph, [connect('E.a','E.b')])).directions.size, 0)
  assert.equal(inspectCircuit(assemble([['ac','E'], parts[1]], wires)).directions.size, 0)
})

test('measurement diagrams flag concurrent shorted supply and bypassed load', () => {
  const graph = assemble([['cell','E'], ['lamp','L'], ['voltmeter','V']],
    [['E.a','L.a'], ['L.b','E.b'], ['V.a','L.a'], ['V.b','L.b'], ['E.a','E.b']])
  const ids = inspectCircuit(graph).findings.map((f) => f.id)
  assert.ok(ids.includes('short:E') && ids.includes('bypass:L'))
  const reversed = assemble([['cell','E'], ['voltmeter','V']], [['E.a','V.b'], ['E.b','V.a']])
  assert.ok(inspectCircuit(reversed).findings.some((f) => f.id === 'polarity:V'))
})
