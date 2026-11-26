import {
  isSupply,
  pairKey,
  terminals,
  type CircuitGraph,
  type Piece,
  type Wire,
} from './editorGraph.js'
import { diagramOnly, isDiode } from './teachingParts.js'

export type Finding = { id: string; pin: string; title: string; reason: string; correction: string }
type Edge = { a: string; b: string; weight: number; key: string }
type MeterState = '正向偏转' | '反向偏转' | '无电流' | '无电压' | '有电压'

function adjacency(edges: Pick<Edge, 'a' | 'b'>[]) {
  const result = new Map<string, string[]>()
  for (const { a, b } of edges) {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      const list = result.get(from) ?? []
      list.push(to)
      result.set(from, list)
    }
  }
  return result
}
function walk(start: string, neighbors: Map<string, string[]>, stopAt?: Set<string>) {
  const parents = new Map<string, string>([[start, start]])
  const queue = [start]
  for (let i = 0; i < queue.length; i++) {
    if (stopAt?.has(queue[i])) {
      continue
    }
    for (const next of neighbors.get(queue[i]) ?? []) {
      if (!parents.has(next)) {
        parents.set(next, queue[i])
        queue.push(next)
      }
    }
  }
  return parents
}

// 仅作通断演示。用相同的负载电阻和很小的导线电阻解节点电势，不输出额定电流或功率。
function currentDirections(
  edges: Edge[],
  positive: string,
  negative: string,
  volts = new Map<string, number>()
) {
  const directions = new Map<string, 1 | -1>()
  const reachable = walk(positive, adjacency(edges))
  if (!reachable.has(negative)) {
    for (const pin of reachable.keys()) {
      volts.set(pin, 1)
    }
    for (const pin of walk(negative, adjacency(edges)).keys()) {
      volts.set(pin, 0)
    }
    return directions
  }
  const unknown = [...reachable.keys()].filter((p) => p !== positive && p !== negative)
  const idx = new Map(unknown.map((p, i) => [p, i]))
  const n = unknown.length
  const m = unknown.map(() => new Float64Array(n + 1))
  for (const { a, b, weight } of edges) {
    for (const [pin, other] of [
      [a, b],
      [b, a],
    ]) {
      const i = idx.get(pin)
      if (i === undefined) {
        continue
      }
      m[i][i] += weight
      const j = idx.get(other)
      if (j !== undefined) {
        m[i][j] -= weight
      } else if (other === positive) {
        m[i][n] += weight
      }
    }
  }
  // 接到参考电位的连通电阻网络对应正定矩阵。
  for (let k = 0; k < n; k++) {
    for (let i = k + 1; i < n; i++) {
      if (m[i][k] === 0) {
        continue
      }
      const ratio = m[i][k] / m[k][k]
      for (let j = k; j <= n; j++) {
        m[i][j] -= ratio * m[k][j]
      }
    }
  }
  volts.set(positive, 1)
  volts.set(negative, 0)
  for (let i = n - 1; i >= 0; i--) {
    let v = m[i][n]
    for (let j = i + 1; j < n; j++) {
      v -= m[i][j] * (volts.get(unknown[j]) ?? 0)
    }
    volts.set(unknown[i], v / m[i][i])
  }
  for (const { a, b, weight, key } of edges) {
    const va = volts.get(a),
      vb = volts.get(b)
    if (va === undefined || vb === undefined) {
      continue
    }
    const current = (va - vb) * weight
    if (Math.abs(current) > 1e-7) {
      directions.set(key, current > 0 ? 1 : -1)
    }
  }
  return directions
}
function metalEdges(g: CircuitGraph, includeMeters = true): Edge[] {
  const wires = g.wires.map(([a, b]) => ({ a, b, key: pairKey(a, b), weight: 1000 }))
  for (const p of g.parts) {
    if ((p.kind === 'switch' && p.closed) || p.kind === 'changeover') {
      wires.push({ a: p.id + '.a', b: p.id + (p.closed ? '.b' : '.c'), key: p.id, weight: 1000 })
    }
    if (
      (includeMeters && (p.kind === 'ammeter' || p.kind === 'inductor')) ||
      (p.kind === 'fuse' && p.closed) ||
      (p.kind === 'resistanceBox' && p.setting === 0)
    ) {
      wires.push({ a: p.id + '.a', b: p.id + '.b', key: p.id, weight: 1000 })
    }
    if (p.kind === 'rheostat') {
      wires.push({ a: p.id + '.c', b: p.id + '.d', key: p.id + ':bar', weight: 1000 })
      if (p.setting === 0 || p.setting === 100) {
        wires.push({
          a: p.id + (p.setting === 0 ? '.a' : '.b'),
          b: p.id + '.c',
          key: p.id + ':end',
          weight: 1000,
        })
      }
    }
  }
  return wires
}
export function inspectCircuit(g: CircuitGraph) {
  const schematic = new Set<string>()
  if (!diagramOnly(g.parts)) {
    return { ...inspect(g, true), schematic }
  }
  const partOf = (pin: string) => pin.split('.')[0]
  const neighbors = adjacency(g.wires.map(([a, b]) => ({ a: partOf(a), b: partOf(b) })))
  const visited = new Set<string>(),
    live = new Set<string>(),
    directions = new Map<string, 1 | -1>(),
    shortDirections = new Map<string, 1 | -1>(),
    bypassWires = new Set<string>(),
    blockedDirections = new Map<string, 1 | -1>(),
    blockedPins = new Set<string>()
  const findings: Finding[] = []
  const meters = new Map<string, MeterState>()
  for (const part of g.parts) {
    if (visited.has(part.id)) {
      continue
    }
    const group = walk(part.id, neighbors)
    const parts = g.parts.filter((p) => group.has(p.id))
    const circuit = { ...g, parts, wires: g.wires.filter(([a]) => group.has(partOf(a))) }
    const study = diagramOnly(parts)
    for (const p of parts) {
      visited.add(p.id)
      if (study) {
        schematic.add(p.id)
      }
    }
    const result = study ? inspectSchematic(circuit) : inspect(circuit, false)
    for (const finding of result.findings) {
      if (finding.id === 'supply-count' && findings.some((f) => f.id === finding.id)) {
        continue
      }
      findings.push(finding)
    }
    for (const id of result.live) {
      live.add(id)
    }
    for (const [id, direction] of result.directions) {
      directions.set(id, direction)
    }
    for (const [id, direction] of result.shortDirections) {
      shortDirections.set(id, direction)
    }
    for (const wireKey of result.bypassWires) {
      bypassWires.add(wireKey)
    }
    for (const [id, direction] of result.blockedDirections) {
      blockedDirections.set(id, direction)
    }
    for (const pin of result.blockedPins) {
      blockedPins.add(pin)
    }
    for (const [id, reading] of result.meters) {
      meters.set(id, reading)
    }
  }
  return {
    findings,
    live,
    directions,
    shortDirections,
    bypassWires,
    blockedDirections,
    blockedPins,
    schematic,
    meters,
  }
}

function inspectSchematic(g: CircuitGraph) {
  const findings: Finding[] = []
  const wired = new Set(g.wires.flat())
  const metal = adjacency(metalEdges(g, false))
  const sources = g.parts.filter(isSupply)
  const dc = sources.length === 1 && sources[0].kind === 'cell' ? terminals(sources[0]) : undefined
  const positive = dc && walk(dc[0], metal),
    negative = dc && walk(dc[1], metal)
  if (!sources.length) {
    findings.push({
      id: 'supply-count',
      pin: terminals(g.parts[0])[0],
      title: '缺少电源',
      reason: '图中没有供电元件。',
      correction: '若要构成工作电路，请接入电源。',
    })
  }
  for (const p of g.parts) {
    const [a, b] = terminals(p)
    if (
      p.kind === 'voltmeter' &&
      dc &&
      positive?.has(b) &&
      negative?.has(a) &&
      !positive.has(dc[1])
    ) {
      findings.push({
        id: 'polarity:' + p.id,
        pin: a,
        title: '电压表正负接线柱接反',
        reason: '负接线柱连到了电源正极，正接线柱连到了电源负极。',
        correction: '断开开关，对调电压表的两根引线。',
      })
    }
    if (b && walk(a, metal).has(b)) {
      if (isSupply(p)) {
        findings.push({
          id: 'short:' + p.id,
          pin: a,
          title: '电源短路',
          reason: '两个电源端子经导线或闭合触点直接相通。',
          correction: '断开电源，移除跨接两极的导电旁路。',
        })
      } else if (
        terminals(p).length === 2 &&
        !['switch', 'fuse'].includes(p.kind) &&
        !(p.kind === 'resistanceBox' && p.setting === 0)
      ) {
        findings.push({
          id: 'bypass:' + p.id,
          pin: a,
          title: '元件被短接',
          reason: p.name + ' 的两端接到了同一个导电节点。',
          correction: '检查跨接两端的导线，按实验接法移除旁路。',
        })
      }
    }
    if (
      p.kind === 'ammeter' &&
      sources.some((s) => {
        const [u, v] = terminals(s),
          pos = walk(u, metal),
          neg = walk(v, metal)
        return !pos.has(v) && ((pos.has(a) && neg.has(b)) || (pos.has(b) && neg.has(a)))
      })
    ) {
      findings.push({
        id: 'meter-short:' + p.id,
        pin: a,
        title: '电流表跨接电源',
        reason: '电流表内阻很小，跨在电源两端会造成近似短路。',
        correction: '先断开开关，将电流表串入要测量的支路。',
      })
    }
    const pins = terminals(p)
    const danglingJunction =
      p.kind === 'junction' && g.wires.filter((wire) => wire.includes(a)).length === 1
    const groups =
      p.kind === 'relay'
        ? [[pins[0]], [pins[1]], [pins[2]], pins.slice(3)]
        : p.kind === 'changeover'
          ? [[pins[0]], pins.slice(1)]
          : p.kind === 'rheostat'
            ? wired.has(a) && wired.has(b)
              ? []
              : [pins.slice(0, 2), pins.slice(2)]
            : pins.map((pin) => [pin])
    for (const group of groups) {
      if (!group.some((pin) => wired.has(pin)) || danglingJunction) {
        const pin = group[0]
        findings.push({
          id: 'loose:' + pin,
          pin,
          title: danglingJunction ? '接线点悬空' : '端子未接线',
          reason: danglingJunction
            ? pin + ' 只接了一根导线，支路在此中断。'
            : p.name + ' 的 ' + group.join(' 或 ') + ' 尚未连接。',
          correction: '按实验目的核对该组端子应接入的支路。',
        })
      }
    }
  }
  return {
    findings,
    live: new Set<string>(),
    directions: new Map<string, 1 | -1>(),
    shortDirections: new Map<string, 1 | -1>(),
    bypassWires: new Set<string>(),
    blockedDirections: new Map<string, 1 | -1>(),
    blockedPins: new Set<string>(),
    meters: new Map<string, MeterState>(),
  }
}

function resistiveEdges(p: Piece): Edge[] {
  if (!p.closed) {
    return []
  }
  if (p.kind === 'rheostat') {
    const left = (p.setting ?? 50) / 100
    return [left, 1 - left].flatMap((fraction, i) =>
      fraction > 0
        ? [
            {
              a: p.id + (i ? '.b' : '.a'),
              b: p.id + '.c',
              key: p.id + (i ? ':right' : ':left'),
              weight: 1 / fraction,
            },
          ]
        : []
    )
  }
  // The three environmental settings model only the ordering of conductance, without calibrated sensor data.
  const weight =
    p.kind === 'resistanceBox'
      ? 1 / (p.setting ?? 10)
      : p.kind === 'photoresistor' || p.kind === 'thermistor'
        ? 2 ** ((p.setting ?? 1) - 1)
        : 1
  return [{ a: p.id + '.a', b: p.id + '.b', key: p.id, weight }]
}

function inspect(g: CircuitGraph, suggestWire: boolean) {
  const findings: Finding[] = []
  const meters = new Map<string, MeterState>()
  let live = new Set<string>()
  let directions = new Map<string, 1 | -1>()
  let shortDirections = new Map<string, 1 | -1>()
  const bypassWires = new Set<string>()
  const blockedDirections = new Map<string, 1 | -1>()
  const blockedPins = new Set<string>()
  const sources = g.parts.filter(isSupply)
  const hint = (id: string, pin: string, title: string, reason: string, correction: string) =>
    findings.push({ id, pin, title, reason, correction })
  if (!g.parts.length) {
    return {
      findings,
      live,
      directions,
      shortDirections,
      bypassWires,
      blockedDirections,
      blockedPins,
      meters,
    }
  }
  if (sources.length !== 1) {
    hint(
      'supply-count',
      (sources[1] ?? g.parts[0]).id + '.a',
      sources.length ? '多电源待分析' : '缺少电源',
      sources.length ? '当前课堂通断模型支持单个独立电源。' : '电路中没有提供电能的元件。',
      sources.length
        ? '先保留一个电源，检查其供电回路。'
        : '加入电源，把工作支路接在它的两个不同端子之间。'
    )
    return {
      findings,
      live,
      directions,
      shortDirections,
      bypassWires,
      blockedDirections,
      blockedPins,
      meters,
    }
  }
  const s = sources[0],
    [pos, neg] = terminals(s)
  const conductor = metalEdges(g)
  const loads = g.parts.filter(
    (p) =>
      !isSupply(p) &&
      ![
        'switch',
        'junction',
        'changeover',
        'ammeter',
        'voltmeter',
        'fuse',
        'earth',
        'capacitor',
        'inductor',
      ].includes(p.kind) &&
      !(p.kind === 'resistanceBox' && p.setting === 0)
  )
  const switches = g.parts.filter((p) => p.kind === 'switch')
  let loadEdges = loads.flatMap(resistiveEdges)
  const diode = loads.find((p) => isDiode(p.kind))
  // With one diode in a passive DC network, a positive test resistance has the same
  // current sign as the forward branch. Use that sign to select its conducting state.
  const diodeDirection =
    diode && currentDirections([...conductor, ...loadEdges], pos, neg).get(diode.id)
  if (diode && (diodeDirection !== 1 || diode.kind === 'diode')) {
    loadEdges = loadEdges.filter((e) => e.key !== diode.id)
    if (diodeDirection === 1) {
      conductor.push({ a: diode.id + '.a', b: diode.id + '.b', key: diode.id, weight: 1000 })
    }
  }
  const metal = adjacency(conductor)
  const trace = walk(pos, metal),
    negativeMetal = walk(neg, metal)
  if (!trace.has(neg)) {
    for (const sw of switches.filter((p) => !p.closed)) {
      const [a, b] = terminals(sw)
      if ((trace.has(a) && negativeMetal.has(b)) || (trace.has(b) && negativeMetal.has(a))) {
        hint(
          'switch-short:' + sw.id, a, '闭合 ' + sw.id + ' 会使电源短路',
          `${sw.id} 的两个端子分别经低阻通路接到 ${s.id} 的两极。闭合后电流会绕过用电器。`,
          `保持 ${sw.id} 断开。沿电源两极分别追踪接线，确认工作电流必须经过负载才能回到另一极。`
        )
      }
    }
  }
  if (
    diode?.kind === 'led' &&
    diodeDirection === 1 &&
    trace.has(diode.id + '.a') &&
    negativeMetal.has(diode.id + '.b')
  ) {
    hint(
      'limit:' + diode.id,
      diode.id + '.a',
      '发光二极管缺少限流电阻',
      '发光二极管直接接在电源两端，电流可能超过额定值。',
      '断开开关，在这一支路串入限流电阻，再接通电源。'
    )
  }
  function bypassRoute(from: string, to: string, parents: Map<string, string>): Wire | undefined {
    let pin = to
    while (pin !== from) {
      const previous = parents.get(pin)
      if (previous === undefined) {
        throw new Error('缺少故障路径节点')
      }
      if (g.wires.some(([a, b]) => pairKey(a, b) === pairKey(previous, pin))) {
        return [previous, pin]
      }
      pin = previous
    }
    return undefined
  }
  if (trace.has(neg)) {
    for (const meter of g.parts.filter((p) => p.kind === 'ammeter')) {
      const external = adjacency(conductor.filter((e) => e.key !== meter.id))
      const fromPos = walk(pos, external),
        fromNeg = walk(neg, external)
      const [a, b] = terminals(meter)
      if (
        !fromPos.has(neg) &&
        ((fromPos.has(a) && fromNeg.has(b)) || (fromPos.has(b) && fromNeg.has(a)))
      ) {
        hint(
          'meter-short:' + meter.id,
          a,
          '电流表跨接电源',
          meter.id + ' 内阻很小，电流绕过负载，直接返回电源。',
          '断开开关，将电流表串入要测量的支路。'
        )
      }
    }
    const wire = bypassRoute(pos, neg, trace)
    if (s.kind === 'cell') {
      shortDirections = currentDirections(conductor, pos, neg)
    }
    hint(
      'short:' + s.id,
      wire?.[1] ?? neg,
      '电源短路',
      '电源两端之间存在绕过负载的低阻通路。',
      wire
        ? `先断开开关，检查 ${wire[0]} 与 ${wire[1]} 之间的导线。断开这条旁路，并让电流经过用电器后再返回电源。`
        : '断开开关，移除直接跨接电源的通路。'
    )
  }
  const degree = new Map<string, number>()
  for (const pin of g.wires.flat()) {
    degree.set(pin, (degree.get(pin) ?? 0) + 1)
  }
  for (const p of g.parts) {
    const pins = terminals(p)
    const wiredPins = pins.filter((pin) => degree.has(pin))
    if (
      p.kind === 'rheostat' &&
      wiredPins.length === 2 &&
      pins.slice(2).every((pin) => degree.has(pin))
    ) {
      hint(
        'wiper:' + p.id,
        wiredPins[0],
        '滑动变阻器只接了金属杆',
        '两个上端子都连接滑片，移动滑片也不会改变接入的电阻。',
        '要调节电流，将其中一根引线改接到电阻丝的一端。'
      )
    }
    for (const pin of pins) {
      const count = degree.get(pin) ?? 0
      if (p.kind === 'rheostat' && !count) {
        const pair = pins.indexOf(pin) < 2 ? pins.slice(0, 2) : pins.slice(2)
        if (wiredPins.length >= 2 || pair.some((pin) => degree.has(pin))) {
          continue
        }
      }
      if (
        p.kind === 'changeover' &&
        pin !== p.id + '.a' &&
        terminals(p)
          .slice(1)
          .some((other) => degree.has(other))
      ) {
        continue
      }
      if (count === 0 || (p.kind === 'junction' && count === 1)) {
        hint(
          'loose:' + pin,
          pin,
          '接线端悬空',
          `${p.name}（${pin}）在此处没有接入完整支路。`,
          `按预期接法将 ${pin} 接到本支路下一元件的空端或对应公共节点；多余的接线点可移除。`
        )
      }
    }
  }
  const bypassedPairs: { a: string; b: string; parents: Map<string, string> }[] = []
  for (const p of loads.filter(
    (p) => p.kind !== 'rheostat' && !(p.kind === 'diode' && diodeDirection === 1)
  )) {
    const [a, b] = terminals(p),
      parents = walk(a, metal)
    if (parents.has(b)) {
      bypassedPairs.push({ a, b, parents })
      const w = bypassRoute(a, b, parents)
      hint(
        'bypass:' + p.id,
        a,
        '用电器被短接',
        `${p.name}的两个端子被另一条导电路径直接连通。`,
        w
          ? `断开开关，检查旁路导线 ${w[0]} ↔ ${w[1]}，去掉旁路并保留经过用电器的路径。`
          : '移除跨在用电器两端的旁路。'
      )
    }
  }
  if (!trace.has(neg)) {
    // 理想导线与闭合开关连通的端子属于同一节点。短接负载的两端电压严格为零。
    const nodes = new Map<string, string>()
    for (const pin of metal.keys()) {
      if (!nodes.has(pin)) {
        for (const member of walk(pin, metal).keys()) {
          nodes.set(member, pin)
        }
      }
    }
    const node = (pin: string) => nodes.get(pin) ?? pin
    const volts = new Map<string, number>()
    const powered = currentDirections(
      loadEdges.map((e) => ({ ...e, a: node(e.a), b: node(e.b) })),
      node(pos),
      node(neg),
      volts
    )
    const edges = [...conductor, ...loadEdges]
    const currents = currentDirections(
      [...conductor, ...loadEdges.filter((e) => powered.has(e.key))],
      pos,
      neg
    )
    live = new Set(currents.keys())
    for (const p of loads.filter((p) => p.kind === 'rheostat')) {
      if ([':left', ':right', ':bar', ':end'].some((k) => live.has(p.id + k))) {
        live.add(p.id)
      }
    }
    if (s.kind === 'cell') {
      directions = currents
    }
    if (live.size) {
      live.add(s.id)
    }
    if (s.kind === 'cell') {
      for (const { a, b, parents } of bypassedPairs) {
        let pin = b
        while (pin !== a) {
          const previous = parents.get(pin)
          if (previous === undefined) {
            break
          }
          const key = pairKey(previous, pin)
          if (currents.has(key) && g.wires.some(([u, v]) => pairKey(u, v) === key)) {
            bypassWires.add(key)
          }
          pin = previous
        }
      }
      const hasSwitchedOnSupply = (() => {
        if (switches.length === 0 || live.size > 0 || switches.every((sw) => sw.closed)) {
          return true
        }
        if (switches.every((sw) => !sw.closed)) {
          return false
        }
        const idealLoadLinks = g.parts
          .filter((p) => !isSupply(p) && !['switch', 'junction', 'changeover'].includes(p.kind))
          .flatMap((p) => {
            const pins = terminals(p)
            return pins.length === 2 ? [{ a: pins[0], b: pins[1] }] : []
          })
        const idealBase = [
          ...g.wires.map(([a, b]) => ({ a, b })),
          ...idealLoadLinks,
          ...g.parts
            .filter((p) => p.kind === 'changeover')
            .map((p) => ({ a: p.id + '.a', b: p.id + (p.closed ? '.b' : '.c') })),
        ]
        const withAllSwitches = adjacency([
          ...idealBase,
          ...switches.map((sw) => ({ a: sw.id + '.a', b: sw.id + '.b' })),
        ])
        if (!walk(pos, withAllSwitches).has(neg)) {
          return true
        }
        for (const openSw of switches.filter((sw) => !sw.closed)) {
          const withoutOne = adjacency([
            ...idealBase,
            ...switches
              .filter((sw) => sw !== openSw)
              .map((sw) => ({ a: sw.id + '.a', b: sw.id + '.b' })),
          ])
          if (!walk(pos, withoutOne).has(neg)) {
            return false
          }
        }
        return true
      })()

      if (hasSwitchedOnSupply && g.wires.length > 0) {
        const forbiddenPins = new Set<string>([neg, ...negativeMetal.keys()])
        if (live.size > 0) {
          for (const p of g.parts) {
            for (const pin of terminals(p)) {
              const v = volts.get(node(pin))
              if (v !== undefined && v <= 1e-6) {
                forbiddenPins.add(pin)
              }
            }
          }
        }
        const visitedProbe = new Set<string>([pos])
        const probeQueue: string[] = [pos]
        if (live.size > 0) {
          const liveAdj = adjacency([
            ...g.wires
              .filter(([a, b]) => currents.has(pairKey(a, b)))
              .map(([a, b]) => ({ a, b })),
            ...conductor.filter((e) => currents.has(e.key)),
            ...loadEdges.filter((e) => currents.has(e.key)),
          ])
          for (const pin of walk(pos, liveAdj).keys()) {
            if (!forbiddenPins.has(pin) && !visitedProbe.has(pin)) {
              visitedProbe.add(pin)
              probeQueue.push(pin)
            }
          }
        }

        type ProbeStep = { to: string; wireKey?: string; forward?: 1 | -1 }
        const probeAdj = new Map<string, ProbeStep[]>()
        const addStep = (from: string, to: string, wireKey?: string, forward?: 1 | -1) => {
          const list = probeAdj.get(from) ?? []
          list.push({ to, wireKey, forward })
          probeAdj.set(from, list)
        }
        for (const [a, b] of g.wires) {
          const key = pairKey(a, b)
          if (currents.has(key)) {
            continue
          }
          addStep(a, b, key, 1)
          addStep(b, a, key, -1)
        }
        for (const e of conductor) {
          addStep(e.a, e.b)
          addStep(e.b, e.a)
        }
        for (const p of loads) {
          if (!p.closed || live.has(p.id) || (diode === p && diodeDirection !== 1)) {
            continue
          }
          if (p.kind === 'rheostat') {
            const wiredPins = terminals(p).filter((pin) => degree.has(pin))
            if (wiredPins.length >= 2) {
              addStep(p.id + '.c', p.id + '.d')
              addStep(p.id + '.d', p.id + '.c')
              if (degree.has(p.id + '.a')) {
                addStep(p.id + '.a', p.id + '.c')
                addStep(p.id + '.c', p.id + '.a')
              }
              if (degree.has(p.id + '.b')) {
                addStep(p.id + '.b', p.id + '.c')
                addStep(p.id + '.c', p.id + '.b')
              }
            }
          } else {
            addStep(p.id + '.a', p.id + '.b')
            addStep(p.id + '.b', p.id + '.a')
          }
        }

        for (let i = 0; i < probeQueue.length; i++) {
          const u = probeQueue[i]
          for (const step of probeAdj.get(u) ?? []) {
            if (forbiddenPins.has(step.to) || visitedProbe.has(step.to)) {
              continue
            }
            visitedProbe.add(step.to)
            probeQueue.push(step.to)
            if (step.wireKey && step.forward && !currents.has(step.wireKey)) {
              blockedDirections.set(step.wireKey, step.forward)
            }
          }
        }

        const partMap = new Map(g.parts.map((p) => [p.id, p]))
        const hasSeriesMeterFinding = (id: string) =>
          findings.some((f) => f.id === 'meter-series:' + id)
        for (const pin of visitedProbe) {
          if (pin === pos) {
            continue
          }
          const partId = pin.slice(0, pin.indexOf('.'))
          const part = partMap.get(partId)
          if (!part) {
            continue
          }
          const count = degree.get(pin) ?? 0
          const isOpenPart =
            !part.closed && ['switch', 'lamp', 'fuse'].includes(part.kind)
          const isBlockedComponent =
            (part.kind === 'voltmeter' && hasSeriesMeterFinding(part.id)) ||
            part.kind === 'capacitor' ||
            (isDiode(part.kind) && diodeDirection === -1) ||
            (part.kind === 'changeover' && pin === part.id + '.a' && !degree.has(part.id + (part.closed ? '.b' : '.c')))
          const isLoose =
            (count === 0 && part.kind !== 'rheostat') ||
            (part.kind === 'junction' && count === 1)
          if (isOpenPart || isBlockedComponent || isLoose) {
            blockedPins.add(pin)
          }
        }
      }
    }
    const possible = adjacency([
      ...edges,
      ...switches
        .filter((p) => !p.closed)
        .map((p) => ({ a: p.id + '.a', b: p.id + '.b', key: p.id, weight: 1000 })),
    ])
    const attached = walk(pos, possible),
      other = walk(neg, possible)
    // A healthy parallel branch must not link the two supply rails while tracing
    // a voltmeter's external wiring. Open two-terminal devices are valid test points.
    const rails = new Set([node(pos), node(neg)])
    const external = adjacency(
      g.parts
        .filter((p) => !isSupply(p) && p.kind !== 'voltmeter')
        .flatMap((p) => {
          const pins = terminals(p)
          if (pins.length === 2) {
            return [{ a: node(pins[0]), b: node(pins[1]) }]
          }
          return p.kind === 'rheostat'
            ? pins.slice(1).map((pin) => ({ a: node(pins[0]), b: node(pin) }))
            : []
        })
    )
    const singleRail = (pin: string) => {
      const reached = walk(node(pin), external, rails)
      const ends = [...rails].filter((rail) => reached.has(rail))
      return ends.length === 1 ? ends[0] : undefined
    }
    for (const meter of g.parts.filter((p) =>
      ['voltmeter', 'ammeter', 'galvanometer'].includes(p.kind)
    )) {
      const [a, b] = terminals(meter)
      if (!degree.has(a) || !degree.has(b)) {
        continue
      }
      const va = volts.get(node(a)),
        vb = volts.get(node(b))
      if (s.kind === 'cell') {
        if (meter.kind !== 'voltmeter') {
          const sign = currents.get(meter.id)
          meters.set(meter.id, sign === 1 ? '正向偏转' : sign === -1 ? '反向偏转' : '无电流')
        } else if (node(a) === node(b)) {
          meters.set(meter.id, '无电压')
        } else if (va !== undefined && vb !== undefined) {
          const difference = va - vb
          meters.set(
            meter.id,
            Math.abs(difference) < 1e-7 ? '无电压' : difference > 0 ? '有电压' : '反向偏转'
          )
        }
      }
      if (meters.get(meter.id) === '反向偏转' && meter.kind !== 'galvanometer') {
        hint(
          'polarity:' + meter.id,
          a,
          meter.name + '正负接线柱接反',
          meter.id + ' 的 b 端接在高电势侧。',
          '断开开关，对调这只表的两根引线。'
        )
      }
      const railA = meter.kind === 'voltmeter' && singleRail(a)
      const railB = meter.kind === 'voltmeter' && singleRail(b)
      if (railA && railB && railA !== railB && !(rails.has(node(a)) && rails.has(node(b)))) {
        hint(
          'meter-series:' + meter.id,
          a,
          '电压表串入工作回路',
          '电压表内阻很大，这条支路在理想模型中没有电流。',
          '断开开关，恢复用电器的通路，再把电压表并接在被测元件的两端。'
        )
      }
    }
    for (const p of loads.filter((p) => p.closed)) {
      if (
        !attached.has(p.id + '.a') &&
        !other.has(p.id + '.a') &&
        !findings.some((f) => f.pin.startsWith(p.id + '.'))
      ) {
        hint(
          'isolated:' + p.id,
          p.id + '.a',
          '支路脱离电源',
          `${p.name}所在的一组元件与电源分离。`,
          '将该支路的两端分别接入供电回路的分流点和汇流点。'
        )
      } else if (
        live.size &&
        !live.has(p.id) &&
        !isDiode(p.kind) &&
        !findings.some((f) => f.pin.startsWith(p.id + '.')) &&
        g.parts.every((part) => part.closed)
      ) {
        hint(
          'equal:' + p.id,
          p.id + '.a',
          '两端等电位',
          `${p.name} 两端的电势相同，当前没有电流经过它。`,
          '若要让它工作，沿两端导线检查所接节点，将支路接在有电压差的两个节点之间。'
        )
      }
    }
    if (
      !findings.length &&
      !live.size &&
      !(loads.length === 0 && g.parts.some((p) => p.kind === 'voltmeter'))
    ) {
      const selector = g.parts.find((p) => p.kind === 'changeover')
      const open = g.parts.find((p) => !p.closed && ['switch', 'lamp', 'fuse'].includes(p.kind))
      if (selector && !open) {
        hint(
          'selector:' + selector.id,
          selector.id + '.a',
          '当前掷位未接通负载',
          '按当前掷位沿公共端追踪，没有经过负载的闭合回路。',
          '核对两个掷端对应的导线，再拨动开关观察。'
        )
        return {
          findings,
          live,
          directions,
          shortDirections,
          bypassWires,
          blockedDirections,
          blockedPins,
          meters,
        }
      }
      if (!open && diode && diodeDirection === -1) {
        hint(
          'reverse:' + diode.id,
          diode.id + '.a',
          '二极管反向截止',
          diode.id + ' 的阴极接在高电势侧，这条支路没有电流。',
          '若要让它正向导通，断开开关，对调二极管的两根引线。'
        )
        return {
          findings,
          live,
          directions,
          shortDirections,
          bypassWires,
          blockedDirections,
          blockedPins,
          meters,
        }
      }
      if (!open && g.parts.some((p) => p.kind === 'capacitor')) {
        return {
          findings,
          live,
          directions,
          shortDirections,
          bypassWires,
          blockedDirections,
          blockedPins,
          meters,
        }
      }
      hint(
        open ? 'open:' + open.id : 'no-loop',
        open ? open.id + '.a' : pos,
        open ? '回路断开' : '缺少工作通路',
        open
          ? `${open.name}处于${open.kind === 'switch' ? '断开' : open.kind === 'fuse' ? '熔断' : '取下'}状态，目前没有经过负载的闭合通路。`
          : '当前接线没有经过用电器返回电源的工作通路。',
        open
          ? `检查其他连接后，${open.kind === 'switch' ? '闭合' : open.kind === 'fuse' ? '更换' : '装回'} ${open.id}，再检查通路。`
          : '检查从电源一端出发能否经过负载回到另一端。'
      )
    }
  }
  const loose = findings.filter((f) => f.id.startsWith('loose:'))
  if (suggestWire && loose.length === 2 && findings.length === 2) {
    const [a, b] = loose.map((f) => f.pin)
    const candidate: Wire = [a, b]
    if (!g.wires.some(([u, v]) => pairKey(u, v) === pairKey(a, b))) {
      const result = inspect({ ...g, wires: [...g.wires, candidate] }, false)
      if (result.live.size && !result.findings.length) {
        for (const f of loose) {
          f.correction = `先断开开关，用一根导线连接 ${a} 与 ${b}，再闭合开关。这条接法可补全当前回路。`
        }
      }
    }
  }
  return {
    findings,
    live,
    directions,
    shortDirections,
    bypassWires,
    blockedDirections,
    blockedPins,
    meters,
  }
}
