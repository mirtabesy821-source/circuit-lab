import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

// Node 直接执行 TS 源码时，复用前端构建对本地 .js 导入的解析方式。
const resolver = registerHooks({
  resolve(id, context, next) {
    if (
      context.parentURL?.includes('/features/experiment/') &&
      /^\.\/(board|contract|editorGraph|teachingParts|partCaption|partParams)\.js$/.test(id)
    ) {
      return next(id.replace(/\.js$/, '.ts'), context)
    }
    return next(id, context)
  },
})
const { applyEdits, emptyGraph, templateWorkspace, insertOnWire } =
  await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { routeCircuit } = await import('../src/features/experiment/wireRoute.ts')
resolver.deregister()

const connect = (from, to) => ({ op: 'connect', from, to })
const set = (id, closed) => ({ op: 'set', id, closed })
const template = (circuit, switchPosition = 'main') =>
  templateWorkspace({ action: 'open_experiment', circuit, switchPosition }).graphs[0]

test('a junction splits the selected wire at the clicked point and accepts a branch', () => {
  const graph = applyEdits(template('two_lamps_series'), [set('S', true)])
  const [from, to] = graph.wires[0]
  const key = [from, to].sort().join('|')
  graph.currentLabels = { [key]: 'I' }
  const point = { x: 67, y: 85 }
  const split = insertOnWire(graph, [from, to], { point, direction: { x: 1, y: 0 } })
  const junction = split.parts.find(p => !graph.parts.some(old => old.id === p.id))
  assert.deepEqual([junction.kind, junction.x, junction.y], ['junction', 67, 85])
  const pin = junction.id + '.a'
  assert.deepEqual(split.wires.filter(w => w.includes(pin)), [[from, pin], [pin, to]])
  assert.equal(split.wires.some(w => w.includes(from) && w.includes(to)), false)
  assert.deepEqual(Object.values(split.currentLabels), ['I'])
  assert.equal(inspectCircuit(split).live.has('L1'), true)
  const branched = applyEdits(split, [
    { op: 'add', kind: 'lamp', id: 'extra', x: 160, y: 200 }, connect(pin, 'extra.a'),
  ])
  assert.equal(branched.wires.filter(w => w.includes(pin)).length, 3)
})

test('dropping a switch on a vertical wire puts its contacts in series and respects orientation', () => {
  const graph = applyEdits(template('two_lamps_series'), [
    set('S', true), { op: 'add', kind: 'switch', id: 'K', x: 65, y: 240 },
  ])
  const [from, to] = graph.wires.find(w => w.includes('Jleft0.a') && w.includes('Jleft1.a'))
  const hit = { point: { x: 30, y: 134 }, direction: { x: 0, y: 1 } }
  const split = insertOnWire(graph, [from, to], hit, 'K')
  const inserted = split.parts.find(p => p.id === 'K')
  assert.deepEqual([inserted.x, inserted.y, inserted.rotation], [30, 134, 270])
  assert.deepEqual(split.wires.filter(w => w.includes('K.a') || w.includes('K.b')),
    [[from, 'K.b'], ['K.a', to]])
  assert.equal(inspectCircuit(split).live.has('L1'), false)
  assert.equal(inspectCircuit(applyEdits(split, [set('K', true)])).live.has('L1'), true)
  assert.throws(() => insertOnWire(split, split.wires[0], hit, 'K'), /已接线/)
})

test('canvas deletion follows loose elbows on both sides and stops at a surviving branch', () => {
  const ids = ['T', 'J1', 'J2', 'J3', 'spare', 'loose']
  const graph = applyEdits(emptyGraph(), [
    ...ids.map((id, i) => ({ op: 'add', id, kind: 'junction', x: 65 + 30 * i, y: 90 })),
    ...['A', 'B', 'C'].map((id, i) => ({ op: 'add', id, kind: 'lamp', x: 90 + 110 * i, y: 180 })),
    connect('A.a', 'T.a'), connect('B.a', 'T.a'), connect('T.a', 'J1.a'),
    connect('J1.a', 'J2.a'), connect('J2.a', 'J3.a'), connect('J3.a', 'C.a'),
    connect('B.b', 'loose.a'),
  ])
  const cut = applyEdits(graph, [{ op: 'disconnect', from: 'J1.a', to: 'J2.a' }], { pruneDangling: true })
  assert.deepEqual(cut.wires, [['A.a', 'T.a'], ['B.a', 'T.a'], ['B.b', 'loose.a']])
  assert.deepEqual(cut.parts.map(p => p.id), ['T', 'spare', 'loose', 'A', 'B', 'C'])
  assert.equal(cut.changes.removedWires.length, 4)
  const removed = applyEdits(graph, [{ op: 'remove', id: 'C' }], { pruneDangling: true })
  assert.deepEqual(removed.wires, cut.wires)
})

test('multi-terminal insertions use the wiper, selected throw, winding or coil, and earth uses its single pin', () => {
  for (const [kind, contacts] of [
    ['rheostat', ['a', 'd']], ['changeover', ['a', 'c']], ['transformer', ['a', 'b']],
    ['relay', ['a', 'b']], ['earth', ['a', 'a']],
  ]) {
    const graph = applyEdits(emptyGraph(), [
      { op: 'add', kind: 'lamp', id: 'L1', x: 80, y: 100 },
      { op: 'add', kind: 'lamp', id: 'L2', x: 400, y: 100 },
      { op: 'add', kind, id: 'P', x: 200, y: 220, flipped: true },
      ...(kind === 'changeover' ? [set('P', false)] : []), connect('L1.b', 'L2.a'),
    ])
    const next = insertOnWire(graph, graph.wires[0], { point: { x: 240, y: 100 }, direction: { x: 1, y: 0 } }, 'P')
    const used = next.wires.flat().filter(pin => pin.startsWith('P.')).sort()
    assert.deepEqual(used, contacts.map(port => 'P.' + port), kind)
    assert.equal(next.wires.length, 2)
  }
})

test('wire edits keep edge junctions on the lead and short-wire insertions clear of neighboring parts', () => {
  const graph = applyEdits(emptyGraph(), [
    { op: 'add', kind: 'rheostat', id: 'R1', x: 100, y: 60 },
    { op: 'add', kind: 'rheostat', id: 'R2', x: 190, y: 60 },
    { op: 'add', kind: 'resistor', id: 'R3', x: 300, y: 190 },
    connect('R1.d', 'R2.c'), connect('R1.b', 'R2.a'),
  ])
  const direction = { x: 1, y: 0 }
  const split = insertOnWire(graph, graph.wires[0], { point: { x: 145, y: 18 }, direction })
  assert.equal(split.parts.find(p => p.kind === 'junction').y, 18)
  const inline = insertOnWire(graph, graph.wires[1], { point: { x: 145, y: 60 }, direction }, 'R3')
  const resistor = inline.parts.find(p => p.id === 'R3')
  assert.ok(Math.abs(resistor.y - 60) > 50)
  assert.equal(resistor.x, 145)
  assert.equal(routeCircuit(inline.parts, inline.wires, 300).crowded, false)
})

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

test('a series ammeter passes current and a parallel voltmeter leaves the lamp lit', () => {
  const loop = assemble([['cell','E'], ['ammeter','A'], ['lamp','L']], [
    ['E.a','A.a'], ['A.b','L.a'], ['L.b','E.b'],
  ])
  const result = inspectCircuit(loop)
  assert.ok(result.live.has('L'), 'lamp in the measured branch should light')
  assert.equal(result.directions.get('A'), 1)
  const measured = applyEdits(loop, [
    { op: 'add', kind: 'voltmeter', id: 'V', x: 220, y: 260 },
    connect('V.a','L.a'), connect('V.b','L.b'),
  ])
  assert.ok(inspectCircuit(measured).live.has('L'))
  assert.ok(!inspectCircuit(measured).live.has('V'))
  assert.equal(inspectCircuit(measured).meters.get('V'), '有电压')
  assert.equal(inspectCircuit(measured).meters.get('A'), '正向偏转')
  assert.deepEqual(inspectCircuit(measured).findings, [])
  const wrong = assemble([['cell','E'], ['voltmeter','V'], ['lamp','L']], [
    ['E.a','V.a'], ['V.b','L.a'], ['L.b','E.b'],
  ])
  assert.ok(!inspectCircuit(wrong).live.has('L'))
  assert.ok(inspectCircuit(wrong).findings.some(f => f.id === 'meter-series:V'))
  const parallel = applyEdits(wrong, [
    { op: 'add', id: 'L2', kind: 'lamp', x: 260, y: 350 },
    connect('E.a', 'L2.a'), connect('L2.b', 'E.b'),
  ])
  assert.ok(inspectCircuit(parallel).live.has('L2'))
  assert.ok(inspectCircuit(parallel).findings.some(f => f.id === 'meter-series:V'))
})

test('manual edits retain coordinates in the wide and upper parts of the drawing surface', () => {
  const graph = assemble([['junction', 'J']], [])
  const moved = applyEdits(graph, [{ op: 'move', id: 'J', x: 720, y: 22 }])
  assert.equal(moved.parts[0].x, 720)
  assert.equal(moved.parts[0].y, 22)
})

test('add and move edits support flipped and rotation=270 while rejecting invalid orientation', () => {
  const added = applyEdits(emptyGraph(), [
    { op: 'add', id: 'E1', kind: 'cell', x: 180, y: 120, flipped: true },
    { op: 'add', id: 'A1', kind: 'ammeter', x: 70, y: 180, rotation: 270 },
    { op: 'add', id: 'J1', kind: 'junction', x: 40, y: 80 },
  ])
  assert.equal(added.parts[0].flipped, true)
  assert.equal(added.parts[1].rotation, 270)
  const moved = applyEdits(added, [
    { op: 'move', id: 'E1', x: 200, y: 120, flipped: false },
    { op: 'move', id: 'A1', x: 100, y: 180, rotation: null },
  ])
  assert.equal(moved.parts[0].flipped, undefined)
  assert.equal(moved.parts[1].rotation, undefined)
  assert.throws(() =>
    applyEdits(added, [{ op: 'add', id: 'E2', kind: 'cell', x: 120, y: 120, rotation: 90 }])
  )
  assert.throws(() =>
    applyEdits(added, [{ op: 'move', id: 'J1', x: 60, y: 80, rotation: 270 }])
  )
})

const seriesWithLamp = (kind, a = 'X.a', b = 'X.b') => assemble(
  [['cell', 'E'], [kind, 'X'], ['lamp', 'L']],
  [['E.a', a], [b, 'L.a'], ['L.b', 'E.b']]
)

test('classroom loads, sensors, current meters and intact fuses carry branch current', () => {
  for (const kind of ['motor', 'buzzer', 'galvanometer', 'thermistor', 'photoresistor', 'resistor',
    'microwave', 'fridge', 'tv', 'washer', 'fan', 'fuse', 'resistanceBox']) {
    const result = inspectCircuit(seriesWithLamp(kind))
    assert.ok(result.live.has('X') && result.live.has('L'), kind)
    assert.deepEqual(result.findings, [], kind)
  }
  const blown = inspectCircuit(applyEdits(seriesWithLamp('fuse'), [set('X', false)]))
  assert.ok(!blown.live.has('L') && blown.findings.some(f => f.id === 'open:X'))
  const reversed = inspectCircuit(seriesWithLamp('ammeter', 'X.b', 'X.a'))
  assert.ok(reversed.live.has('L') && reversed.findings.some(f => f.id === 'polarity:X'))
  const grounded = applyEdits(seriesWithLamp('resistor'), [
    { op: 'add', id: 'PE', kind: 'earth', x: 200, y: 220 }, connect('E.b', 'PE.a'),
  ])
  assert.ok(inspectCircuit(grounded).live.has('L'))
  assert.ok(!inspectCircuit(grounded).live.has('PE'))
})

test('DC diodes respect polarity, capacitors block steady current and ideal coils conduct', () => {
  for (const kind of ['diode', 'led']) {
    assert.ok(inspectCircuit(seriesWithLamp(kind)).live.has('L'), kind)
    const reverse = inspectCircuit(seriesWithLamp(kind, 'X.b', 'X.a'))
    assert.ok(!reverse.live.has('L') && reverse.findings.some(f => f.id === 'reverse:X'), kind)
  }
  const direct = (kind) => assemble([['cell', 'E'], [kind, 'X']], [['E.a','X.a'], ['X.b','E.b']])
  assert.ok(inspectCircuit(direct('diode')).findings.some(f => f.id === 'short:E'))
  assert.ok(inspectCircuit(direct('led')).findings.some(f => f.id === 'limit:X'))
  assert.equal(inspectCircuit(seriesWithLamp('capacitor')).live.size, 0)
  assert.ok(inspectCircuit(seriesWithLamp('inductor')).live.has('L'))
  const mixed = applyEdits(seriesWithLamp('ammeter'), [
    { op: 'add', kind: 'transformer', id: 'T', x: 220, y: 280 },
  ])
  const result = inspectCircuit(mixed)
  assert.ok(result.live.has('L'))
  assert.deepEqual([...result.schematic], ['T'])
})

test('a finite-resistance meter completes a forward diode branch', () => {
  for (const [kind, diodeResistance] of [['diode', 0], ['led', 10]]) {
    for (const [meterKind, resistance] of [['ammeter', 2], ['voltmeter', 100]]) {
      const graph = assemble([['cell', 'E'], [kind, 'D'], ['resistor', 'R'], [meterKind, 'M']], [
        ['E.a', 'D.a'], ['D.b', 'R.a'], ['R.b', 'M.a'], ['M.b', 'E.b'],
      ])
      const measured = inspectCircuit(applyEdits(graph, [
        { op: 'configure', id: 'M', params: { internalResistance: resistance } },
      ]))
      const expected = 3 / (10 + resistance + diodeResistance)
      assert.ok(Math.abs(measured.metrics.get('R').current - expected) < 1e-6, kind + ' + ' + meterKind)
    }
  }
})

test('reverse-biased diodes sustain voltage with zero current and power', () => {
  for (const kind of ['diode', 'led']) {
    const graph = seriesWithLamp(kind, 'X.b', 'X.a')
    const result = inspectCircuit(graph)
    const diode = result.metrics.get('X')
    assert.equal(diode.signedVoltage, -3)
    assert.equal(diode.signedCurrent, 0)
    assert.equal(diode.power, 0)
    assert.equal(result.live.has('X'), false)
  }
})

test('a voltmeter across an open fuse agrees with the fuse voltage', () => {
  const graph = assemble([['cell', 'E'], ['fuse', 'F'], ['resistor', 'R'], ['voltmeter', 'V']], [
    ['E.a', 'F.a'], ['F.b', 'R.a'], ['R.b', 'E.b'], ['V.a', 'F.a'], ['V.b', 'F.b'],
  ])
  for (const edit of [set('F', false), { op: 'configure', id: 'F', params: { maxCurrent: 0.1 } }]) {
    const result = inspectCircuit(applyEdits(graph, [edit]))
    assert.equal(result.metrics.get('V').voltage, 3)
    assert.equal(result.metrics.get('F').voltage, 3)
    assert.equal(result.metrics.get('F').current, 0)
    assert.equal(result.metrics.get('F').power, 0)
  }
  assert.equal(inspectCircuit(graph).metrics.get('F').voltage, 0)
})

test('resistance settings change the branch and distinguish wiper, fixed and shorted ends', () => {
  const pot = assemble([['cell','E'], ['rheostat','X'], ['voltmeter','V']], [
    ['E.a','X.a'], ['X.b','E.b'], ['V.a','X.c'], ['V.b','X.b'],
  ])
  const adjust = (graph, value) => inspectCircuit(applyEdits(graph, [{ op: 'adjust', id: 'X', value }]))
  assert.equal(adjust(pot, 0).meters.get('V'), '有电压')
  assert.equal(adjust(pot, 100).meters.get('V'), '无电压')
  const bar = inspectCircuit(seriesWithLamp('rheostat', 'X.c', 'X.d'))
  assert.ok(bar.live.has('L') && bar.findings.some(f => f.id === 'wiper:X'))
  const box = assemble([['cell','E'], ['resistanceBox','X']], [['E.a','X.a'],['X.b','E.b']])
  assert.ok(adjust(box, 9999).live.has('X'))
  assert.ok(adjust(box, 0).findings.some(f => f.id === 'short:E'))
  assert.throws(() => adjust(box, -1))
})

test('light and NTC temperature settings unbalance a bridge in the expected direction', () => {
  for (const kind of ['photoresistor', 'thermistor']) {
    const bridge = assemble([['cell','E'], [kind,'X'], ['resistor','R'], ['resistor','P'], ['resistor','Q'], ['voltmeter','V']], [
      ['E.a','X.a'], ['X.b','R.a'], ['R.b','E.b'], ['E.a','P.a'], ['P.b','Q.a'], ['Q.b','E.b'],
      ['V.a','X.b'], ['V.b','P.b'],
    ])
    const reading = value => inspectCircuit(applyEdits(bridge, [{ op: 'adjust', id: 'X', value }])).meters.get('V')
    assert.deepEqual([reading(0), reading(1), reading(2)], ['反向偏转', '无电压', '有电压'])
  }
})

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
  assert.deepEqual(inspectCircuit(g).findings.map(f => f.id), ['open:S'])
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
    assert.ok(['A', 'R', 'Rp'].every(id => checked.live.has(id)))
    assert.ok(!checked.live.has('V'))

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

test('parallel lamps with an open supply switch are dark without a bypass', () => {
  const graph = assemble([['cell','E'], ['switch','S'], ['lamp','P'], ['lamp','Q'], ['ammeter','A'], ['voltmeter','V']], [
    ['E.a','S.a'], ['S.b','P.a'], ['P.a','V.a'], ['V.a','Q.a'], ['E.b','V.b'], ['V.b','P.b'], ['P.b','A.b'], ['A.a','Q.b'],
  ])
  const initial = inspectCircuit(graph)
  assert.equal(initial.findings.some(f => f.id.startsWith('bypass:')), false)
  assert.equal(initial.live.size, 0)
  const on = inspectCircuit(applyEdits(graph, [set('S', true)]))
  assert.ok(on.live.has('P') && on.live.has('Q') && on.metrics.get('A').current > 0)
})

test('a jumper around two series lamps bypasses the entire branch while the first lamp stays lit', () => {
  const g = assemble([['cell','E'], ['lamp','L1'], ['lamp','L2'], ['lamp','L3'], ['junction','J']], [
    ['E.a','L1.a'], ['L1.b','L2.a'], ['L2.b','L3.a'], ['L3.b','E.b'],
    ['L1.b','J.a'], ['J.a','E.b'],
  ])
  const result = inspectCircuit(g)
  assert.deepEqual(result.findings.map(f => f.id).sort(), ['bypass:L2','bypass:L3'])
  assert.deepEqual([...result.bypassWires].sort(), ['E.b|J.a','J.a|L1.b'])
  assert.equal(result.live.has('L1'), true)
  for (const id of ['L2','L3']) {
    assert.equal(result.live.has(id), false)
    assert.ok(Math.abs(result.metrics.get(id).current) < 1e-9)
  }
  const restored = inspectCircuit(applyEdits(g, [{op:'remove', id:'J'}]))
  assert.deepEqual(restored.findings, [])
  assert.ok(['L1','L2','L3'].every(id => restored.live.has(id)))
})

test('a balanced bridge has an equipotential detector without a bypass wire', () => {
  const result = inspectCircuit(assemble([['cell','E'], ...['A','B','C','D','M'].map(id => ['resistor',id])], [
    ['E.a','A.a'], ['E.a','C.a'], ['A.b','B.a'], ['C.b','D.a'], ['B.b','E.b'], ['D.b','E.b'],
    ['A.b','M.a'], ['C.b','M.b'],
  ]))
  assert.ok(result.findings.some(f => f.id === 'equal:M'))
  assert.equal(result.bypassWires.size, 0)
})

test('a bypassed lamp stays dark and the other series lamp lights, while a supply short stops both', () => {
  const graph = applyEdits(template('two_lamps_series'), [set('S', true), connect('L1.a', 'L1.b')])
  const { findings, live, bypassWires } = inspectCircuit(graph)
  assert.ok(findings.some((f) => f.id === 'bypass:L1'))
  assert.equal(live.has('L1'), false)
  assert.equal(live.has('L2'), true)
  assert.equal(bypassWires.has('L1.a|L1.b'), true)
  const short = inspectCircuit(applyEdits(graph, [connect('E.a', 'E.b')]))
  assert.equal(short.findings[0].id, 'short:E')
  assert.equal(short.live.size, 0)
  assert.equal(short.shortDirections.get('E.a|E.b'), 1)
  assert.equal(short.shortDirections.has('L2.a|L2.b'), false)
})

test('open main switch shows no current flow, while post-switch open and short faults visualize where current flows or stops', () => {
  const series = template('two_lamps_series')
  const openMain = inspectCircuit(series)
  assert.equal(openMain.directions.size, 0)
  assert.equal(openMain.shortDirections.size, 0)
  assert.equal(openMain.blockedDirections.size, 0)
  assert.equal(openMain.blockedPins.size, 0)

  // Close main switch S and remove L2 in series: current passes L1 and stops at L2.a.
  const seriesBreak = inspectCircuit(applyEdits(series, [set('S', true), set('L2', false)]))
  assert.equal(seriesBreak.live.size, 0)
  assert.ok(seriesBreak.blockedPins.has('L2.a'))
  assert.ok(seriesBreak.blockedDirections.get('L1.b|L2.a') === 1)
  assert.equal(seriesBreak.blockedDirections.has('L2.b|Jright1.a'), false)

  // Parallel current measurement: close S and remove L1. L2 carries live current, L1 branch stops at L1.a, ammeter reads zero.
  const parallelMeter = templateWorkspace({
    action: 'open_experiment',
    circuit: 'parallel_current_measurement',
    meterPosition: 'branch1',
  }).graphs[0]
  const branchBreak = inspectCircuit(
    applyEdits(parallelMeter, [set('S', true), set('L1', false)])
  )
  assert.ok(branchBreak.live.has('L2') && !branchBreak.live.has('L1'))
  assert.equal(branchBreak.meters.get('A'), '无电流')
  assert.ok(branchBreak.blockedPins.has('L1.a'))
  assert.ok(branchBreak.blockedDirections.has('Jleft0.a|L1.a'))
  assert.equal(branchBreak.blockedDirections.has('A.b|Jright0.a'), false)
  assert.equal(branchBreak.blockedDirections.has('A.a|L1.b'), false)

  // Supply short across parallel circuit: short path flows, lamp branches have no short current.
  const parallelShort = inspectCircuit(
    applyEdits(parallelMeter, [set('S', true), connect('Jleft2.a', 'Jright2.a')])
  )
  assert.equal(parallelShort.live.size, 0)
  assert.ok(parallelShort.shortDirections.has('Jleft2.a|Jright2.a'))
  assert.equal(parallelShort.shortDirections.has('Jleft0.a|L1.a'), false)
  assert.equal(parallelShort.shortDirections.has('Jleft1.a|L2.a'), false)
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
