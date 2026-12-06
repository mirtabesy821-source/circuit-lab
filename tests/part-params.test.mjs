import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'

const sourceRoot = new URL('../src/', import.meta.url).href
globalThis.__API_ORIGIN__ = ''
const resolver = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(sourceRoot) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url === sourceRoot + 'services/api/client.ts') {
      const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' })
      return { format: 'module', shortCircuit: true, source }
    }
    return next(url, context)
  },
})

const { applyEdits, emptyGraph, emptyWorkspace, templateWorkspace } =
  await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { composeCircuit, executeCircuitTool } =
  await import('../src/features/experiment/circuitTools.ts')
const { partSummaryTag, usesBenchSupply } = await import('../src/features/experiment/partParams.ts')
const { routeCircuit } = await import('../src/features/experiment/wireRoute.ts')
const { setApiKey } = await import('../src/services/settings.ts')
resolver.deregister()
delete globalThis.__API_ORIGIN__

const approx = (actual, expected, tol = 1e-4) => {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `expected ${expected} ± ${tol}, got ${actual}`
  )
}

test('bench supply follows the voltage and appliance in the current diagram', () => {
  const source = { kind: 'cell', params: { voltage: 12 } }
  assert.equal(usesBenchSupply(source, [source, { kind: 'lamp' }]), false)
  assert.equal(usesBenchSupply(source, [source, { kind: 'microwave', params: { ratedVoltage: 12 } }]), true)
  assert.equal(usesBenchSupply(source, [source, { kind: 'motor', params: { ratedVoltage: 24 } }]), true)
  const high = { ...source, params: { voltage: 12.5, internalResistance: 1 } }
  assert.equal(usesBenchSupply(high, [high]), true)
  assert.equal(usesBenchSupply({ ...high, sourceSymbol: 'plates' }, [high]), false)
  assert.equal(usesBenchSupply({ ...source, sourceSymbol: 'dc' }, [source]), true)
  const graph = applyEdits(emptyGraph(), [{ op: 'add', id: 'E', kind: 'cell', x: 100, y: 80, params: { voltage: 48 } }])
  assert.equal(graph.parts[0].params.voltage, 48)
  assert.equal(usesBenchSupply(graph.parts[0], graph.parts), true)
})

test('configure edit updates params/name, resets to default and marks changes accurately', () => {
  const base = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_series',
    switchPosition: 'main',
  }).graphs[0]

  const configured = applyEdits(base, [
    { op: 'configure', id: 'E', params: { voltage: 6, internalResistance: 1 } },
    { op: 'configure', id: 'L1', params: { resistance: 20 }, name: '大阻值灯 L1' },
  ])
  assert.deepEqual(configured.parts.find((p) => p.id === 'E')?.params, {
    voltage: 6,
    internalResistance: 1,
  })
  assert.equal(configured.parts.find((p) => p.id === 'L1')?.name, '大阻值灯 L1')
  assert.ok(configured.changes?.parts.includes('E') && configured.changes?.parts.includes('L1'))
  assert.equal(partSummaryTag(configured.parts.find((p) => p.id === 'E')), '6V/1Ω')

  const reset = applyEdits(configured, [
    { op: 'configure', id: 'E', params: null },
    { op: 'configure', id: 'L1', params: null, name: '灯泡 L1' },
  ])
  assert.equal('params' in reset.parts.find((p) => p.id === 'E'), false)
  assert.equal(reset.parts.find((p) => p.id === 'L1')?.name, '灯泡 L1')

  assert.throws(() => applyEdits(base, [{ op: 'configure', id: 'E', params: { voltage: 381 } }]))
  assert.throws(() =>
    applyEdits(base, [{ op: 'configure', id: 'Jleft0', params: { resistance: 10 } }])
  )
  assert.throws(() => applyEdits(base, [{ op: 'configure', id: 'L1', name: '   ' }]))
})

test('series voltage divider and parallel current divider compute exact physical metrics', () => {
  const series = composeCircuit({
    title: '串联分压测试',
    branches: [
      [
        { kind: 'resistor', id: 'R1', params: { resistance: 10 } },
        { kind: 'resistor', id: 'R2', params: { resistance: 20 } },
      ],
    ],
    trunk: [
      { kind: 'switch', id: 'S', closed: true },
      { kind: 'cell', id: 'E', params: { voltage: 6 } },
    ],
    railMeter: { side: 'left', id: 'A' },
    voltmeters: [{ id: 'V2', across: 'R2' }],
  })
  const sr = inspectCircuit(series)
  assert.deepEqual(sr.findings, [])
  approx(sr.metrics.get('A')?.current, 0.2)
  approx(sr.metrics.get('R1')?.voltage, 2)
  approx(sr.metrics.get('R2')?.voltage, 4)
  approx(sr.metrics.get('R2')?.power, 0.8)
  approx(sr.metrics.get('V2')?.voltage, 4)
  assert.equal(sr.metrics.get('V2')?.meterDisplay, '4 V')

  const parallel = composeCircuit({
    title: '并联分流测试',
    branches: [
      [{ kind: 'resistor', id: 'R1', params: { resistance: 10 } }],
      [{ kind: 'resistor', id: 'R2', params: { resistance: 20 } }],
    ],
    trunk: [
      { kind: 'switch', id: 'S', closed: true },
      { kind: 'cell', id: 'E', params: { voltage: 6 } },
    ],
    railMeter: { side: 'left', id: 'A' },
  })
  const pr = inspectCircuit(parallel)
  approx(pr.metrics.get('R1')?.current, 0.6)
  approx(pr.metrics.get('R2')?.current, 0.3)
  approx(pr.metrics.get('A')?.current, 0.9)
  approx(pr.metrics.get('E')?.power, 5.4)
})

test('closed-circuit Ohm law and non-ideal meter internal resistance model systematic errors', () => {
  const withInternal = composeCircuit({
    title: '闭合电路欧姆定律',
    branches: [[{ kind: 'resistor', id: 'R', params: { resistance: 10 } }]],
    trunk: [
      { kind: 'switch', id: 'S', closed: true },
      { kind: 'cell', id: 'E', params: { voltage: 6, internalResistance: 2 } },
    ],
    voltmeters: [{ id: 'V', across: 'R' }],
  })
  const res = inspectCircuit(withInternal)
  approx(res.metrics.get('R')?.current, 0.5)
  approx(res.metrics.get('E')?.voltage, 5)
  approx(res.metrics.get('V')?.voltage, 5)

  // Internal ammeter connection (V across A + R) vs external (V across R with finite Rv)
  const internalConn = composeCircuit({
    title: '内接误差',
    branches: [
      [
        { kind: 'ammeter', id: 'A', params: { internalResistance: 2 } },
        { kind: 'resistor', id: 'R', params: { resistance: 10 } },
      ],
    ],
    trunk: [{ kind: 'cell', id: 'E', params: { voltage: 6 } }],
    voltmeters: [{ id: 'V', across: ['A', 'R'] }],
  })
  const intRes = inspectCircuit(internalConn)
  approx(intRes.metrics.get('A')?.current, 0.5)
  approx(intRes.metrics.get('R')?.voltage, 5)
  approx(intRes.metrics.get('V')?.voltage, 6)
  assert.ok(intRes.metrics.get('V').voltage > intRes.metrics.get('R').voltage)

  const externalConn = composeCircuit({
    title: '外接误差',
    branches: [
      [
        { kind: 'ammeter', id: 'A' },
        { kind: 'resistor', id: 'R', params: { resistance: 25 } },
      ],
    ],
    trunk: [{ kind: 'cell', id: 'E', params: { voltage: 6 } }],
    voltmeters: [{ id: 'V', across: 'R', params: { internalResistance: 100 } }],
  })
  const extRes = inspectCircuit(externalConn)
  // R || Rv = 20 Ω -> I_A = 6 / 20 = 0.3 A, I_R = 6 / 25 = 0.24 A
  approx(extRes.metrics.get('A')?.current, 0.3)
  approx(extRes.metrics.get('R')?.current, 0.24)
  assert.equal(extRes.live.has('V'), false)
})

test('rheostat maxResistance and wiper setting control circuit current and voltage', () => {
  const base = composeCircuit({
    title: '滑动变阻器调压',
    branches: [
      [
        { kind: 'resistor', id: 'R', params: { resistance: 10 } },
        { kind: 'rheostat', id: 'Rp', setting: 50, params: { maxResistance: 40 } },
      ],
    ],
    trunk: [{ kind: 'cell', id: 'E', params: { voltage: 6 } }],
    railMeter: { side: 'left', id: 'A' },
  })
  // Left-fixed 50% of 40 Ω = 20 Ω; total R = 30 Ω -> I = 0.2 A
  approx(inspectCircuit(base).metrics.get('A')?.current, 0.2)
  approx(inspectCircuit(base).metrics.get('Rp')?.resistance, 20)

  const updated = applyEdits(base, [
    { op: 'configure', id: 'Rp', params: { maxResistance: 100 } },
    { op: 'adjust', id: 'Rp', value: 20 },
  ])
  // 20% of 100 Ω = 20 Ω -> total 30 Ω -> I = 0.2 A; move slider to 80% -> 80 Ω -> total 90 Ω
  const higher = applyEdits(updated, [{ op: 'adjust', id: 'Rp', value: 80 }])
  approx(inspectCircuit(higher).metrics.get('A')?.current, 6 / 90)
  approx(inspectCircuit(higher).metrics.get('Rp')?.resistance, 80)
})

test('fixed meter ranges and fuse rating detect overrange/blown fuse accurately', () => {
  const g = applyEdits(emptyGraph(), [
    { op: 'add', kind: 'cell', id: 'E', x: 100, y: 200, params: { voltage: 6 } },
    { op: 'add', kind: 'fuse', id: 'F', x: 200, y: 200, params: { maxCurrent: 1 } },
    { op: 'add', kind: 'ammeter', id: 'A', x: 300, y: 200, params: { range: '0.6' } },
    { op: 'add', kind: 'resistor', id: 'R', x: 200, y: 90, params: { resistance: 5 } },
    { op: 'add', kind: 'voltmeter', id: 'V', x: 320, y: 90, params: { range: '3' } },
    { op: 'connect', from: 'E.a', to: 'F.a' },
    { op: 'connect', from: 'F.b', to: 'A.a' },
    { op: 'connect', from: 'A.b', to: 'R.a' },
    { op: 'connect', from: 'R.b', to: 'E.b' },
    { op: 'connect', from: 'V.a', to: 'R.a' },
    { op: 'connect', from: 'V.b', to: 'R.b' },
  ])
  // Initial 1.2 A exceeds 1 A fuse, so fuse blows first and opens the loop to protect R.
  const blown = inspectCircuit(g)
  assert.ok(blown.findings.some((f) => f.id === 'overload:F'))
  assert.equal(blown.metrics.get('F')?.operatingState, 'blown')
  assert.equal(blown.live.has('R'), false)
  assert.ok(blown.blockedPins.has('F.a'))

  // With a 2 A fuse intact, 1.2 A and 6 V stay above the 0.6 A / 3 V fixed ranges.
  const overrange = inspectCircuit(
    applyEdits(g, [{ op: 'configure', id: 'F', params: { maxCurrent: 2 } }])
  )
  const overIds = overrange.findings.map((f) => f.id)
  assert.ok(overIds.includes('overrange:A'))
  assert.ok(overIds.includes('overrange:V'))
  assert.equal(overrange.metrics.get('A')?.overloaded, true)

  const safe = applyEdits(g, [
    { op: 'configure', id: 'A', params: { range: '3' } },
    { op: 'configure', id: 'V', params: { range: '15' } },
    { op: 'configure', id: 'F', params: { maxCurrent: 2 } },
  ])
  assert.deepEqual(inspectCircuit(safe).findings, [])
})

test('undervoltage loads do not light up and overvoltage lamps burn out and break the branch', () => {
  // 3V cell with 220V lamp (user scenario: 3V cannot light a 220V bulb!)
  const lowV = composeCircuit({
    title: '3V接220V灯泡',
    branches: [[{ kind: 'lamp', id: 'L1', params: { resistance: 100, ratedVoltage: 220 } }]],
    trunk: [
      { kind: 'switch', id: 'S', closed: true },
      { kind: 'cell', id: 'E', params: { voltage: 3 } },
    ],
  })
  const lowRes = inspectCircuit(lowV)
  assert.equal(lowRes.metrics.get('L1')?.operatingState, 'undervoltage')
  assert.equal(lowRes.metrics.get('L1')?.brightness, 0)
  approx(lowRes.metrics.get('L1')?.current, 0.03)
  assert.match(lowRes.metrics.get('L1')?.statusNote ?? '', /无法点亮/)

  // 220V AC supply lights a 220V 40W bulb normally.
  const ratedAc = composeCircuit({
    title: '220V正常照明',
    branches: [[{ kind: 'lamp', id: 'L1', params: { resistance: 1210, ratedVoltage: 220 } }]],
    trunk: [
      { kind: 'switch', id: 'S', closed: true },
      { kind: 'ac', id: 'E', params: { voltage: 220 } },
    ],
  })
  const acRes = inspectCircuit(ratedAc)
  assert.equal(acRes.metrics.get('L1')?.operatingState, 'normal')
  assert.ok((acRes.metrics.get('L1')?.brightness ?? 0) > 0.7)

  // Parallel 12V supply: 3V lamp L1 burns out and breaks its branch; 12V lamp L2 stays lit.
  const parallelBurn = composeCircuit({
    title: '过压烧毁支路断开',
    branches: [
      [{ kind: 'lamp', id: 'L1', params: { resistance: 10, ratedVoltage: 3 } }],
      [{ kind: 'lamp', id: 'L2', params: { resistance: 24, ratedVoltage: 12 } }],
    ],
    trunk: [
      { kind: 'switch', id: 'S', closed: true },
      { kind: 'cell', id: 'E', params: { voltage: 12 } },
    ],
  })
  const burnRes = inspectCircuit(parallelBurn)
  assert.equal(burnRes.metrics.get('L1')?.operatingState, 'burned')
  assert.equal(burnRes.metrics.get('L1')?.brightness, 0)
  assert.equal(burnRes.live.has('L1'), false)
  assert.ok(burnRes.blockedPins.has('L1.a'))
  assert.ok(burnRes.findings.some((f) => f.id === 'burnout:L1'))
  assert.equal(burnRes.live.has('L2'), true)
  assert.equal(burnRes.metrics.get('L2')?.operatingState, 'normal')

  // Fuse protects downstream 3V lamp from burning on 12V when current exceeds fuse maxCurrent.
  const fuseProtected = composeCircuit({
    title: '熔断器保护串联灯泡',
    branches: [[{ kind: 'lamp', id: 'L1', params: { resistance: 10, ratedVoltage: 3 } }]],
    trunk: [
      { kind: 'fuse', id: 'F', params: { maxCurrent: 1 } },
      { kind: 'switch', id: 'S', closed: true },
      { kind: 'cell', id: 'E', params: { voltage: 12 } },
    ],
  })
  const protRes = inspectCircuit(fuseProtected)
  assert.equal(protRes.metrics.get('F')?.operatingState, 'blown')
  assert.ok(!protRes.findings.some((f) => f.id === 'burnout:L1'))
  assert.equal(protRes.metrics.get('L1')?.operatingState, 'off')

  // 3V cell with 220V household appliance or 12V motor/buzzer reports undervoltage.
  const lowMotor = composeCircuit({
    title: '3V接12V电动机',
    branches: [[{ kind: 'motor', id: 'M1', params: { ratedVoltage: 12 } }]],
    trunk: [{ kind: 'cell', id: 'E', params: { voltage: 3 } }],
  })
  assert.equal(inspectCircuit(lowMotor).metrics.get('M1')?.operatingState, 'undervoltage')
})

test('AC appliance ratings and capacitors compute metrics while preserving steady-state continuity rules', () => {
  const home = applyEdits(
    templateWorkspace({
      action: 'open_appliance_circuit',
      appliances: ['microwave', 'fan'],
    }).graphs[0],
    [
      { op: 'set', id: 'S', closed: true },
      { op: 'configure', id: 'load-0', params: { ratedPower: 1100, ratedVoltage: 220 } },
      { op: 'configure', id: 'load-1', params: { ratedPower: 110, ratedVoltage: 220 } },
    ]
  )
  const hr = inspectCircuit(home)
  assert.equal(hr.directions.size, 0)
  approx(hr.metrics.get('load-0')?.current, 5)
  approx(hr.metrics.get('load-0')?.power, 1100)
  approx(hr.metrics.get('load-1')?.current, 0.5)
  approx(hr.metrics.get('E')?.current, 5.5)

  const capLoop = applyEdits(emptyGraph(), [
    { op: 'add', kind: 'cell', id: 'E', x: 100, y: 200, params: { voltage: 6 } },
    { op: 'add', kind: 'capacitor', id: 'C', x: 240, y: 200, params: { capacitance: 200 } },
    { op: 'connect', from: 'E.a', to: 'C.a' },
    { op: 'connect', from: 'C.b', to: 'E.b' },
  ])
  const cr = inspectCircuit(capLoop)
  assert.equal(cr.live.size, 0)
  approx(cr.metrics.get('C')?.voltage, 6)
  approx(cr.metrics.get('C')?.charge, 1200)
})

test('circuit tools configure operation applies params and reports readings', () => {
  const ws0 = emptyWorkspace()
  const built = executeCircuitTool(
    'compose_circuit',
    {
      title: '工具参数测试',
      branches: [[{ kind: 'resistor', id: 'R1', params: { resistance: 12 } }]],
      trunk: [
        { kind: 'switch', id: 'S', closed: true },
        { kind: 'cell', id: 'E', params: { voltage: 6 } },
      ],
      railMeter: { side: 'left', id: 'A' },
    },
    ws0
  )
  assert.equal(built.isError, false)
  const report1 = JSON.parse(built.output)
  approx(report1.whenAllSwitchesClosed.readings.A.current, 0.5)

  const edited = executeCircuitTool(
    'edit_circuit',
    {
      edits: [{ op: 'configure', id: 'R1', params: { resistance: 30 } }],
    },
    built.workspace
  )
  assert.equal(edited.isError, false)
  const report2 = JSON.parse(edited.output)
  approx(report2.whenAllSwitchesClosed.readings.A.current, 0.2)
  approx(report2.whenAllSwitchesClosed.readings.R1.voltage, 6)
})

test('AC circuit computes ammeter/voltmeter RMS readings and overrange without polarity faults', () => {
  const acMetered = composeCircuit({
    title: '交流电表测量',
    branches: [[
      { kind: 'ammeter', id: 'A1', params: { range: '3' } },
      { kind: 'microwave', id: 'D1', params: { ratedPower: 1100, ratedVoltage: 220 } },
    ]],
    trunk: [{ kind: 'ac', id: 'E', params: { voltage: 220 } }],
    voltmeters: [{ id: 'V1', across: 'D1', params: { range: '15' } }],
  })
  const res = inspectCircuit(acMetered)
  approx(res.metrics.get('D1')?.current, 5)
  approx(res.metrics.get('A1')?.current, 5)
  assert.equal(res.metrics.get('A1')?.overloaded, true)
  assert.equal(res.meters.get('A1'), '正向偏转')
  approx(res.metrics.get('V1')?.voltage, 220)
  assert.equal(res.metrics.get('V1')?.overloaded, true)
  assert.equal(res.meters.get('V1'), '有电压')
  assert.ok(!res.findings.some((f) => f.id.startsWith('polarity:')))
  assert.ok(res.findings.some((f) => f.id === 'overrange:A1'))
  assert.ok(res.findings.some((f) => f.id === 'overrange:V1'))
})

test('composeCircuit validates setting bounds and adjustable kinds', () => {
  assert.throws(() =>
    composeCircuit({
      title: '非法变阻器',
      branches: [[{ kind: 'rheostat', id: 'Rp', setting: -50 }]],
      trunk: [{ kind: 'cell', id: 'E' }],
    })
  )
  assert.throws(() =>
    composeCircuit({
      title: '非法电阻箱',
      branches: [[{ kind: 'resistanceBox', id: 'Rx', setting: -10 }]],
      trunk: [{ kind: 'cell', id: 'E' }],
    })
  )
  assert.throws(() =>
    composeCircuit({
      title: '非整数传感器档位',
      branches: [[{ kind: 'thermistor', id: 'Rt', setting: 1.5 }]],
      trunk: [{ kind: 'cell', id: 'E' }],
    })
  )
  assert.throws(() =>
    composeCircuit({
      title: '不可调元件带 setting',
      branches: [[{ kind: 'lamp', id: 'L1', setting: 50 }]],
      trunk: [{ kind: 'cell', id: 'E' }],
    })
  )
})

test('routeCircuit fast mode handles 80-part/180-wire graph within interactive budget', () => {
  let g = emptyGraph()
  const edits = []
  for (let i = 0; i < 80; i++) {
    edits.push({
      op: 'add',
      kind: i === 0 ? 'cell' : 'resistor',
      id: 'P' + i,
      x: 60 + (i % 10) * 90,
      y: 60 + Math.floor(i / 10) * 80,
    })
  }
  let wires = 0
  for (let stride = 1; stride < 80 && wires < 180; stride++) {
    for (let i = 0; i + stride < 80 && wires < 180; i++) {
      edits.push({ op: 'connect', from: `P${i}.b`, to: `P${i + stride}.a` })
      wires++
    }
  }
  g = applyEdits(g, edits)
  const t0 = performance.now()
  const fast = routeCircuit(g.parts, g.wires, 800, 1000, { fast: true })
  const dt = performance.now() - t0
  assert.equal(fast.routes.length, 180)
  assert.ok(dt < 50, `fast routeCircuit took ${dt.toFixed(2)} ms`)
})

test('setApiKey safely ignores localStorage write failures', () => {
  const prev = globalThis.localStorage
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    },
    removeItem: () => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    },
  }
  try {
    assert.doesNotThrow(() => setApiKey('sk-test'))
    assert.doesNotThrow(() => setApiKey(null))
  } finally {
    if (prev === undefined) {
      delete globalThis.localStorage
    } else {
      globalThis.localStorage = prev
    }
  }
})

test('inspectCircuit reports accurate resistance and voltage for shorted-end and voltage-divider rheostats', () => {
  const buildAndInspect = (nets, setting) => {
    const g = composeCircuit({
      title: '变阻器读数',
      components: [
        { id: 'E', kind: 'cell', row: 0, params: { voltage: 12, internalResistance: 0 } },
        { id: 'R0', kind: 'resistor', row: 0, params: { resistance: 10 } },
        { id: 'Rp', kind: 'rheostat', row: 1, setting, params: { maxResistance: 20 } },
      ],
      nets,
    })
    return inspectCircuit(g).metrics.get('Rp')
  }

  for (const [setting, expectedR] of [[0, 20], [30, 14], [70, 6], [100, 0]]) {
    const m = buildAndInspect([['E.a', 'R0.a'], ['R0.b', 'Rp.a', 'Rp.c'], ['E.b', 'Rp.b']], setting)
    approx(m.resistance, expectedR)
    approx(m.voltage, (12 * expectedR) / (10 + expectedR))
  }

  for (const [setting, expectedR] of [[0, 0], [30, 6], [70, 14], [100, 20]]) {
    const m = buildAndInspect([['E.a', 'R0.a'], ['R0.b', 'Rp.a'], ['E.b', 'Rp.b', 'Rp.c']], setting)
    approx(m.resistance, expectedR)
    approx(m.voltage, (12 * expectedR) / (10 + expectedR))
  }

  for (const setting of [0, 50, 100]) {
    const g = composeCircuit({
      title: '分压接法',
      components: [
        { id: 'E', kind: 'cell', row: 0, params: { voltage: 10, internalResistance: 0 } },
        { id: 'Rp', kind: 'rheostat', row: 1, setting, params: { maxResistance: 20 } },
        { id: 'R1', kind: 'resistor', row: 2, params: { resistance: 20 } },
      ],
      nets: [['E.a', 'Rp.a'], ['Rp.c', 'R1.a'], ['E.b', 'Rp.b', 'R1.b']],
    })
    approx(inspectCircuit(g).metrics.get('Rp').resistance, 20)
  }
})
