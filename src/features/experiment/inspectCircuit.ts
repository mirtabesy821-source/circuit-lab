import {
  isSupply,
  pairKey,
  terminals,
  type CircuitGraph,
  type Piece,
  type Wire,
} from './editorGraph.js'
import { diagramOnly, isDiode } from './teachingParts.js'
import {
  effectiveResistance,
  formatCurrent,
  formatNum,
  formatPower,
  formatVoltage,
  resolvedParams,
} from './partParams.js'

export type Finding = { id: string; pin: string; title: string; reason: string; correction: string; bypassPath?: string[] }
export type OperatingState = 'off' | 'undervoltage' | 'dim' | 'normal' | 'bright' | 'burned' | 'blown'
export type PartMetrics = {
  voltage?: number
  signedVoltage?: number
  current?: number
  signedCurrent?: number
  power?: number
  resistance?: number
  charge?: number
  overloaded?: boolean
  overloadReason?: string
  operatingState?: OperatingState
  statusNote?: string
  brightness?: number
  meterDisplay?: string
  meterFraction?: number
}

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

function tracedPath(from: string, to: string, parents: Map<string, string>) {
  const pins = [to]
  for (let pin = to; pin !== from;) {
    const previous = parents.get(pin)
    if (previous === undefined) {
      throw new Error('缺少故障路径节点')
    }
    pins.push(previous)
    pin = previous
  }
  return pins
}

function nodeGroups(graph: CircuitGraph, edges: Pick<Edge, 'a' | 'b'>[]) {
  const neighbors = adjacency(edges)
  const groups = new Map<string, string>()
  for (const pin of graph.parts.flatMap(terminals)) {
    if (!groups.has(pin)) {
      for (const member of walk(pin, neighbors).keys()) {
        groups.set(member, pin)
      }
    }
  }
  return groups
}

export function wireNodeGroups(graph: CircuitGraph) {
  return nodeGroups(graph, graph.wires.map(([a, b]) => ({ a, b })))
}

export function conductiveNodeGroups(
  graph: CircuitGraph, inspection: ReturnType<typeof inspectCircuit>, excludePartId?: string
) {
  const interruptions = new Set(graph.parts.filter(p =>
    inspection.metrics.get(p.id)?.operatingState === 'blown' ||
    (p.kind === 'inductor' && inspection.schematic.has(p.id))
  ).map(p => p.id))
  return nodeGroups(graph, metalEdges(graph).filter(edge => edge.key !== excludePartId && !interruptions.has(edge.key)))
}

// 解稳态节点电势与支路电流。使用部分主元高斯消元，兼容从毫欧到兆欧的参数跨度。
function solveNetwork(
  edges: Edge[],
  positive: string,
  negative: string,
  supplyVoltage = 1,
  volts = new Map<string, number>(),
  edgeCurrents = new Map<string, number>()
) {
  const directions = new Map<string, 1 | -1>()
  const reachable = walk(positive, adjacency(edges))
  if (!reachable.has(negative)) {
    for (const pin of reachable.keys()) {
      volts.set(pin, supplyVoltage)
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
        m[i][n] += weight * supplyVoltage
      }
    }
  }
  for (let k = 0; k < n; k++) {
    let pivot = k
    let best = Math.abs(m[k][k])
    for (let i = k + 1; i < n; i++) {
      const abs = Math.abs(m[i][k])
      if (abs > best) {
        best = abs
        pivot = i
      }
    }
    if (pivot !== k) {
      const tmp = m[k]
      m[k] = m[pivot]
      m[pivot] = tmp
    }
    if (Math.abs(m[k][k]) < 1e-18) {
      continue
    }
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
  volts.set(positive, supplyVoltage)
  volts.set(negative, 0)
  for (let i = n - 1; i >= 0; i--) {
    let v = m[i][n]
    for (let j = i + 1; j < n; j++) {
      v -= m[i][j] * (volts.get(unknown[j]) ?? 0)
    }
    volts.set(unknown[i], Math.abs(m[i][i]) < 1e-18 ? 0 : v / m[i][i])
  }
  for (const { a, b, weight, key } of edges) {
    const va = volts.get(a),
      vb = volts.get(b)
    if (va === undefined || vb === undefined) {
      continue
    }
    const current = (va - vb) * weight
    edgeCurrents.set(key, current)
    if (Math.abs(current) > 1e-9) {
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
    const idealAmmeter = p.kind === 'ammeter' && (resolvedParams(p).internalResistance ?? 0) === 0
    const idealInductor = p.kind === 'inductor' && (resolvedParams(p).resistance ?? 0) === 0
    if (
      (includeMeters && (idealAmmeter || idealInductor)) ||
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
  const metrics = new Map<string, PartMetrics>()
  const wireCurrents = new Map<string, number>()
  const pinPotentials = new Map<string, number>()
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
    for (const [id, metric] of result.metrics) {
      metrics.set(id, metric)
    }
    for (const [wireKey, amps] of result.wireCurrents) {
      wireCurrents.set(wireKey, amps)
    }
    for (const [pin, volts] of result.pinPotentials) {
      pinPotentials.set(pin, volts)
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
    metrics,
    wireCurrents,
    pinPotentials,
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
    metrics: new Map<string, PartMetrics>(),
    wireCurrents: new Map<string, number>(),
    pinPotentials: new Map<string, number>(),
  }
}

function resistiveEdges(p: Piece): Edge[] {
  if (!p.closed) {
    return []
  }
  if (p.kind === 'rheostat') {
    const maxR = resolvedParams(p).maxResistance ?? 20
    const left = (p.setting ?? 50) / 100
    return [left, 1 - left].flatMap((fraction, i) =>
      fraction > 0
        ? [
            {
              a: p.id + (i ? '.b' : '.a'),
              b: p.id + '.c',
              key: p.id + (i ? ':right' : ':left'),
              weight: 1 / (maxR * fraction),
            },
          ]
        : []
    )
  }
  const resistance = effectiveResistance(p) ?? 10
  return [{ a: p.id + '.a', b: p.id + '.b', key: p.id, weight: 1 / resistance }]
}

// Contract ideal conductors first. A series branch is bypassed when both ends return
// to the same net, with no other load or supply connected at an intermediate net.
function seriesReturns(edges: Edge[], node: (pin: string) => string, supplyPins: string[]) {
  const incident = new Map<string, Edge[]>()
  for (const edge of edges) {
    const ends = [node(edge.a), node(edge.b)]
    if (ends[0] === ends[1]) {
      continue
    }
    for (const end of ends) {
      const list = incident.get(end) ?? []
      list.push(edge)
      incident.set(end, list)
    }
  }
  const boundaries = new Set(supplyPins.map(node))
  for (const [net, links] of incident) {
    if (links.length !== 2) {
      boundaries.add(net)
    }
  }
  const seen = new Set<Edge>()
  const branches: { a: string; b: string; loads: Edge[] }[] = []
  for (const start of boundaries) {
    for (const first of incident.get(start) ?? []) {
      let edge = first, net = start
      const a = node(first.a) === start ? first.a : first.b
      const loads: Edge[] = []
      while (!seen.has(edge)) {
        seen.add(edge)
        loads.push(edge)
        const b = node(edge.a) === net ? edge.b : edge.a
        net = node(b)
        if (boundaries.has(net)) {
          if (net === start && a !== b && loads.length > 1) {
            branches.push({ a, b, loads })
          }
          break
        }
        const [left, right] = incident.get(net) as Edge[]
        edge = left === edge ? right : left
      }
    }
  }
  return branches
}

function nonIdealMeterEdges(g: CircuitGraph): Edge[] {
  const edges: Edge[] = []
  for (const p of g.parts) {
    if (p.kind === 'ammeter') {
      const rA = resolvedParams(p).internalResistance ?? 0
      if (rA > 0) {
        edges.push({ a: p.id + '.a', b: p.id + '.b', key: p.id, weight: 1 / rA })
      }
    } else if (p.kind === 'voltmeter') {
      const rV = resolvedParams(p).internalResistance
      if (rV && rV > 0) {
        edges.push({ a: p.id + '.a', b: p.id + '.b', key: p.id, weight: 1 / rV })
      }
    }
  }
  return edges
}

function inspect(g: CircuitGraph, suggestWire: boolean) {
  const findings: Finding[] = []
  const meters = new Map<string, MeterState>()
  const metrics = new Map<string, PartMetrics>()
  const wireCurrents = new Map<string, number>()
  const pinPotentials = new Map<string, number>()
  let live = new Set<string>()
  let directions = new Map<string, 1 | -1>()
  let shortDirections = new Map<string, 1 | -1>()
  const bypassWires = new Set<string>()
  const blockedDirections = new Map<string, 1 | -1>()
  const blockedPins = new Set<string>()
  const sources = g.parts.filter(isSupply)
  const hint = (id: string, pin: string, title: string, reason: string, correction: string) =>
    findings.push({ id, pin, title, reason, correction })
  const emptyResult = () => ({
    findings,
    live,
    directions,
    shortDirections,
    bypassWires,
    blockedDirections,
    blockedPins,
    meters,
    metrics,
    wireCurrents,
    pinPotentials,
  })
  if (!g.parts.length) {
    return emptyResult()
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
    return emptyResult()
  }
  const s = sources[0],
    [pos, neg] = terminals(s)
  const supplyParams = resolvedParams(s)
  const supplyVoltage = supplyParams.voltage ?? (s.kind === 'ac' ? 220 : 3)
  const supplyInternalR = s.kind === 'cell' ? (supplyParams.internalResistance ?? 0) : 0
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
        'transformer',
        'relay',
      ].includes(p.kind) &&
      !(p.kind === 'inductor' && (resolvedParams(p).resistance ?? 0) === 0) &&
      !(p.kind === 'resistanceBox' && p.setting === 0)
  )
  const switches = g.parts.filter((p) => p.kind === 'switch')
  let resistiveBranches = [...loads.flatMap(resistiveEdges), ...nonIdealMeterEdges(g)]
  const diode = loads.find((p) => isDiode(p.kind))
  // With one diode in a passive DC network, a positive test resistance has the same
  // current sign as the forward branch. Use that sign to select its conducting state.
  const diodeDirection =
    diode && solveNetwork([...conductor, ...resistiveBranches], pos, neg, supplyVoltage).get(diode.id)
  if (diode && (diodeDirection !== 1 || diode.kind === 'diode')) {
    resistiveBranches = resistiveBranches.filter((e) => e.key !== diode.id)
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
          'switch-short:' + sw.id,
          a,
          '闭合 ' + sw.id + ' 会使电源短路',
          `${sw.id} 的两个端子分别经低阻通路接到 ${s.id} 的两极。闭合后电流会绕过用电器。`,
          `保持 ${sw.id} 断开。沿电源两极分别追踪接线，确认工作电流必须经过负载才能回到另一极。`
        )
      }
    }
    for (const meter of g.parts.filter((p) => p.kind === 'ammeter')) {
      const [a, b] = terminals(meter)
      if ((trace.has(a) && negativeMetal.has(b)) || (trace.has(b) && negativeMetal.has(a))) {
        hint(
          'meter-short:' + meter.id,
          a,
          '电流表跨接电源',
          meter.id + ' 内阻很小，电流绕过负载，直接返回电源。',
          '断开开关，将电流表串入要测量的支路。'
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
    const path = tracedPath(from, to, parents)
    for (let i = 1; i < path.length; i++) {
      const pin = path[i - 1], previous = path[i]
      if (g.wires.some(([a, b]) => pairKey(a, b) === pairKey(previous, pin))) {
        return [previous, pin]
      }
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
      shortDirections = solveNetwork(conductor, pos, neg, supplyVoltage)
    }
    if (supplyInternalR > 0) {
      metrics.set(s.id, {
        voltage: 0,
        current: supplyVoltage / supplyInternalR,
        power: 0,
        resistance: supplyInternalR,
        overloaded: true,
        overloadReason: '电源短路',
      })
    } else {
      metrics.set(s.id, {
        voltage: 0,
        power: 0,
        overloaded: true,
        overloadReason: '电源短路',
      })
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
      if (p.kind === 'junction' && Boolean(p.nodeLabel) && count === 1) {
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
  const bypassedPairs: { a: string; b: string; parents: Map<string, string>; targets: string[] }[] = []
  for (const p of loads.filter(
    (p) => p.kind !== 'rheostat' && !(p.kind === 'diode' && diodeDirection === 1)
  )) {
    const [a, b] = terminals(p),
      parents = walk(a, metal)
    if (parents.has(b)) {
      bypassedPairs.push({ a, b, parents, targets: [p.id] })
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
  const emfNode = s.id + ':emf'
  const internalKey = s.id + ':internal'
  const applianceSet = new Set(['microwave', 'fridge', 'tv', 'fan', 'washer'])
  if (!trace.has(neg)) {
    type TrippedEntry = {
      kind: 'blown' | 'burned'
      pin: string
      title: string
      reason: string
      correction: string
      preVoltage?: number
      preCurrent?: number
    }
    const tripped = new Map<string, TrippedEntry>()
    let activeConductor = conductor
    let nodes = new Map<string, string>()
    let node = (pin: string) => nodes.get(pin) ?? pin
    let volts = new Map<string, number>()
    let pass1Currents = new Map<string, number>()
    let solveEdges = resistiveBranches
    let pass2Currents = new Map<string, number>()
    let currents = new Map<string, 1 | -1>()

    const maxPasses = Math.max(1, g.parts.length + 1)
    for (let pass = 0; pass < maxPasses; pass++) {
      activeConductor = conductor.filter((e) => !tripped.has(e.key))
      solveEdges = resistiveBranches.filter((e) => !tripped.has(e.key))
      const activeMetal = adjacency(activeConductor)
      nodes = new Map<string, string>()
      for (const pin of activeMetal.keys()) {
        if (!nodes.has(pin)) {
          for (const member of walk(pin, activeMetal).keys()) {
            nodes.set(member, pin)
          }
        }
      }
      node = (pin: string) => nodes.get(pin) ?? pin
      volts = new Map<string, number>()
      pass1Currents = new Map<string, number>()
      const mappedSolveEdges = solveEdges.map((e) => ({ ...e, a: node(e.a), b: node(e.b) }))
      if (supplyInternalR > 0) {
        mappedSolveEdges.unshift({
          a: emfNode,
          b: node(pos),
          key: internalKey,
          weight: 1 / supplyInternalR,
        })
      }
      const powered = solveNetwork(
        mappedSolveEdges,
        supplyInternalR > 0 ? emfNode : node(pos),
        node(neg),
        supplyVoltage,
        volts,
        pass1Currents
      )
      const activeEdges = solveEdges.filter((e) => powered.has(e.key))
      const maxActiveWeight = activeEdges.reduce((m, e) => Math.max(m, e.weight), 1)
      const wireWeight = Math.max(1e5, maxActiveWeight * 1e5)
      const scaledConductor = activeConductor.map((e) => ({ ...e, weight: wireWeight }))
      const pass2Edges = [...scaledConductor, ...activeEdges]
      if (supplyInternalR > 0 && activeEdges.length > 0) {
        pass2Edges.unshift({
          a: emfNode,
          b: pos,
          key: internalKey,
          weight: 1 / supplyInternalR,
        })
      }
      const pass2Volts = new Map<string, number>()
      pass2Currents = new Map<string, number>()
      currents = solveNetwork(
        pass2Edges,
        supplyInternalR > 0 && activeEdges.length > 0 ? emfNode : pos,
        neg,
        supplyVoltage,
        pass2Volts,
        pass2Currents
      )
      currents.delete(internalKey)

      let changed = false
      // 优先检测熔断器过流：熔断器先断开保护支路后续元器件。
      for (const fuse of g.parts.filter((p) => p.kind === 'fuse' && p.closed && !tripped.has(p.id))) {
        const amps = Math.abs(pass2Currents.get(fuse.id) ?? 0)
        const maxI = resolvedParams(fuse).maxCurrent ?? 1
        if (amps > maxI + 1e-6) {
          tripped.set(fuse.id, {
            kind: 'blown',
            pin: fuse.id + '.a',
            title: '熔断器熔断',
            reason: `${fuse.name} 此前电流 ${formatCurrent(amps)}，超过额定电流 ${formatNum(maxI)} A，已自动熔断并切断回路。`,
            correction: '断开开关增大回路总电阻，更换新熔断器或调大额定电流后再通电。',
            preCurrent: amps,
          })
          changed = true
        }
      }
      if (changed) {
        continue
      }

      // 再检测过压烧毁的用电器。
      for (const p of loads) {
        if (!p.closed || tripped.has(p.id)) {
          continue
        }
        const carrying =
          powered.has(p.id) || (p.kind === 'led' && diodeDirection === 1 && Math.abs(pass2Currents.get(p.id) ?? 0) > 1e-9)
        if (!carrying) {
          continue
        }
        const va = volts.get(node(p.id + '.a'))
        const vb = volts.get(node(p.id + '.b'))
        const v = va !== undefined && vb !== undefined ? Math.abs(va - vb) : 0
        if (p.kind === 'lamp') {
          const ratedV = resolvedParams(p).ratedVoltage ?? 3
          if (!p.excludeBurnout && v > ratedV * 1.5 + 1e-6) {
            tripped.set(p.id, {
              kind: 'burned',
              pin: p.id + '.a',
              title: '灯泡过压烧毁',
              reason: `${p.name} 两端电压达到 ${formatVoltage(v)}，远超额定电压 ${formatNum(ratedV)} V，灯丝已烧断导致支路断路。`,
              correction: `断开开关，降低电源电压或串联分压电阻，或更换额定电压匹配 ${formatVoltage(v)} 的灯泡。`,
              preVoltage: v,
            })
            changed = true
          }
        } else if (p.kind === 'led') {
          const ratedV = resolvedParams(p).ratedVoltage ?? 2
          if (v > ratedV * 1.5 + 1e-6) {
            tripped.set(p.id, {
              kind: 'burned',
              pin: p.id + '.a',
              title: '发光二极管过压烧毁',
              reason: `${p.name} 实际电压 ${formatVoltage(v)} 远超额定电压 ${formatNum(ratedV)} V，已烧毁断路。`,
              correction: '断开开关并串联足够阻值的限流电阻，或降低电源电压。',
              preVoltage: v,
            })
            changed = true
          }
        } else if (p.kind === 'motor' || p.kind === 'buzzer') {
          const ratedV = resolvedParams(p).ratedVoltage ?? 3
          if (v > ratedV * 1.5 + 1e-6) {
            tripped.set(p.id, {
              kind: 'burned',
              pin: p.id + '.a',
              title: p.name + '过压烧毁',
              reason: `${p.name} 实际电压 ${formatVoltage(v)} 远超额定电压 ${formatNum(ratedV)} V，已过载损坏并断路。`,
              correction: '断开开关，降低电源电压或换用额定电压匹配的元器件。',
              preVoltage: v,
            })
            changed = true
          }
        } else if (applianceSet.has(p.kind)) {
          const ratedV = resolvedParams(p).ratedVoltage ?? 220
          if (v > ratedV * 1.35 + 1e-6) {
            tripped.set(p.id, {
              kind: 'burned',
              pin: p.id + '.a',
              title: '用电器过压损坏',
              reason: `${p.name} 实际电压 ${formatVoltage(v)} 超过额定电压 ${formatNum(ratedV)} V，内部保护断开或烧毁。`,
              correction: '断开开关，将供电电压调至用电器额定电压范围内。',
              preVoltage: v,
            })
            changed = true
          }
        }
      }
      if (!changed) {
        break
      }
    }

    const voltmeterIds = new Set(g.parts.filter((p) => p.kind === 'voltmeter').map((p) => p.id))
    live = new Set([...currents.keys()].filter((k) => !voltmeterIds.has(k)))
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

    for (const [id, entry] of tripped) {
      hint(entry.kind === 'blown' ? 'overload:' + id : 'burnout:' + id, entry.pin, entry.title, entry.reason, entry.correction)
    }

    for (const [a, b] of g.wires) {
      const key = pairKey(a, b)
      const amps = pass2Currents.get(key)
      if (amps !== undefined && Math.abs(amps) > 1e-9) {
        wireCurrents.set(key, Math.abs(amps))
      }
    }
    for (const p of g.parts) {
      for (const pin of terminals(p)) {
        const v = volts.get(node(pin))
        if (v !== undefined) {
          pinPotentials.set(pin, v)
        }
      }
    }

    // 汇总各元件实测物理量与真实工作状态
    for (const p of loads) {
      const trip = tripped.get(p.id)
      if (trip) {
        const va = volts.get(node(p.id + '.a'))
        const vb = volts.get(node(p.id + '.b'))
        const openV = va !== undefined && vb !== undefined ? Math.abs(va - vb) : (trip.preVoltage ?? 0)
        metrics.set(p.id, {
          voltage: openV,
          current: 0,
          power: 0,
          resistance: effectiveResistance(p),
          brightness: 0,
          overloaded: true,
          overloadReason: trip.title,
          operatingState: 'burned',
          statusNote: trip.reason,
        })
        continue
      }
      if (!p.closed) {
        metrics.set(p.id, {
          voltage: 0,
          current: 0,
          power: 0,
          resistance: effectiveResistance(p),
          operatingState: 'off',
        })
        continue
      }
      if (p.kind === 'rheostat') {
        const maxR = resolvedParams(p).maxResistance ?? 20
        const frac = (p.setting ?? 50) / 100
        const leftR = maxR * frac
        const rightR = maxR * (1 - frac)
        const va = volts.get(node(p.id + '.a'))
        const vb = volts.get(node(p.id + '.b'))
        const vc = volts.get(node(p.id + '.c'))
        const iLeft =
          leftR > 0
            ? pass1Currents.get(p.id + ':left') ?? 0
            : (p.setting ?? 50) === 0
              ? (pass2Currents.get(p.id + ':end') ?? 0)
              : 0
        const iRight =
          rightR > 0
            ? pass1Currents.get(p.id + ':right') ?? 0
            : (p.setting ?? 50) === 100
              ? (pass2Currents.get(p.id + ':end') ?? 0)
              : 0
        const wiredA = degree.has(p.id + '.a')
        const wiredB = degree.has(p.id + '.b')
        const shortedA = wiredA && wiredB && node(p.id + '.a') === node(p.id + '.c')
        const shortedB = wiredA && wiredB && node(p.id + '.b') === node(p.id + '.c')
        const usedR =
          wiredA && !wiredB
            ? leftR
            : wiredB && !wiredA
              ? rightR
              : shortedA && shortedB
                ? 0
                : shortedA
                  ? rightR
                  : shortedB
                    ? leftR
                    : maxR
        const activeV =
          (wiredA && !wiredB) || (shortedB && !shortedA)
            ? va !== undefined && vc !== undefined
              ? Math.abs(va - vc)
              : 0
            : (wiredB && !wiredA) || (shortedA && !shortedB)
              ? vb !== undefined && vc !== undefined
                ? Math.abs(vc - vb)
                : 0
              : shortedA && shortedB
                ? 0
                : va !== undefined && vb !== undefined
                  ? Math.abs(va - vb)
                  : 0
        const power = iLeft * iLeft * leftR + iRight * iRight * rightR
        metrics.set(p.id, {
          voltage: activeV,
          current: Math.max(Math.abs(iLeft), Math.abs(iRight)),
          power,
          resistance: usedR,
        })
        continue
      }
      if (p.kind === 'diode' && diodeDirection === 1) {
        const i = Math.abs(pass2Currents.get(p.id) ?? 0)
        metrics.set(p.id, { voltage: 0, current: i, power: 0, resistance: 0 })
        continue
      }
      const r = effectiveResistance(p) ?? 10
      const va = volts.get(node(p.id + '.a'))
      const vb = volts.get(node(p.id + '.b'))
      const signedV = va !== undefined && vb !== undefined ? va - vb : 0
      const v = Math.abs(signedV)
      const signedI = pass1Currents.get(p.id) ?? 0
      const i = Math.abs(signedI)
      const power = v * i
      let brightness: number | undefined
      let overloaded = false
      let overloadReason: string | undefined
      let operatingState: OperatingState | undefined
      let statusNote: string | undefined

      if (p.kind === 'lamp') {
        const ratedV = resolvedParams(p).ratedVoltage ?? 3
        if (!live.has(p.id)) {
          operatingState = 'off'
          brightness = 0
        } else {
          const ratio = v / ratedV
          if (ratio < 0.28) {
            operatingState = 'undervoltage'
            brightness = 0
            statusNote = `电压过低（实际 ${formatVoltage(v)} / 额定 ${formatNum(ratedV)} V），功率仅 ${formatPower(power)}，无法点亮`
          } else if (ratio < 0.65) {
            operatingState = 'dim'
            brightness = 0.2 + ((ratio - 0.28) / 0.37) * 0.35
            statusNote = `实际电压偏低（${formatVoltage(v)} / 额定 ${formatNum(ratedV)} V），发光偏暗`
          } else if (ratio <= 1.25) {
            operatingState = 'normal'
            brightness = 0.55 + ((ratio - 0.65) / 0.6) * 0.55
          } else {
            operatingState = 'bright'
            brightness = Math.min(1.5, 1.1 + ((ratio - 1.25) / 0.25) * 0.35)
            overloaded = true
            overloadReason = `实际电压 ${formatVoltage(v)} 超过额定 ${formatNum(ratedV)} V`
            statusNote = p.excludeBurnout ? `${overloadReason}，按题设灯丝保持导通` : `${overloadReason}，灯泡过亮且易烧毁`
          }
        }
      } else if (p.kind === 'led') {
        const ratedV = resolvedParams(p).ratedVoltage ?? 2
        if (!live.has(p.id)) {
          operatingState = 'off'
        } else if (v / ratedV < 0.5) {
          operatingState = 'undervoltage'
          statusNote = `实际电压 ${formatVoltage(v)} 远低于额定 ${formatNum(ratedV)} V，无法点亮`
        } else if (v / ratedV > 1.25) {
          operatingState = 'bright'
          overloaded = true
          overloadReason = `实际电压 ${formatVoltage(v)} 超过额定 ${formatNum(ratedV)} V`
          statusNote = `${overloadReason}，建议串联限流电阻`
        } else {
          operatingState = 'normal'
        }
      } else if (p.kind === 'motor' || p.kind === 'buzzer') {
        const ratedV = resolvedParams(p).ratedVoltage ?? 3
        if (!live.has(p.id)) {
          operatingState = 'off'
        } else if (v / ratedV < 0.28) {
          operatingState = 'undervoltage'
          statusNote = `实际电压 ${formatVoltage(v)} 远低于额定 ${formatNum(ratedV)} V，无法正常${p.kind === 'motor' ? '转动' : '发声'}`
        } else if (v / ratedV > 1.25) {
          operatingState = 'bright'
          overloaded = true
          overloadReason = `实际电压 ${formatVoltage(v)} 超过额定 ${formatNum(ratedV)} V`
          statusNote = `${overloadReason}，处于过压运行状态`
        } else {
          operatingState = 'normal'
        }
      } else if (applianceSet.has(p.kind)) {
        const ratedV = resolvedParams(p).ratedVoltage ?? 220
        if (!live.has(p.id)) {
          operatingState = 'off'
        } else if (v / ratedV < 0.5) {
          operatingState = 'undervoltage'
          statusNote = `实际电压 ${formatVoltage(v)} 远低于额定 ${formatNum(ratedV)} V，无法正常工作`
        } else {
          operatingState = 'normal'
        }
      }

      metrics.set(p.id, {
        voltage: v,
        signedVoltage: signedV,
        current: i,
        signedCurrent: signedI,
        power,
        resistance: r,
        ...(operatingState ? { operatingState } : {}),
        ...(statusNote ? { statusNote } : {}),
        ...(brightness !== undefined ? { brightness } : {}),
        ...(overloaded ? { overloaded: true, overloadReason } : {}),
      })
    }

    for (const box of g.parts.filter((p) => p.kind === 'resistanceBox' && p.setting === 0)) {
      metrics.set(box.id, {
        voltage: 0,
        current: box.closed ? Math.abs(pass2Currents.get(box.id) ?? 0) : 0,
        power: 0,
        resistance: 0,
      })
    }

    for (const cap of g.parts.filter((p) => p.kind === 'capacitor')) {
      const va = volts.get(node(cap.id + '.a'))
      const vb = volts.get(node(cap.id + '.b'))
      if (va !== undefined && vb !== undefined) {
        const v = Math.abs(va - vb)
        const c = resolvedParams(cap).capacitance ?? 100
        metrics.set(cap.id, { voltage: v, current: 0, power: 0, charge: v * c })
      }
    }

    for (const fuse of g.parts.filter((p) => p.kind === 'fuse')) {
      const trip = tripped.get(fuse.id)
      const maxI = resolvedParams(fuse).maxCurrent ?? 1
      const va = pinPotentials.get(fuse.id + '.a')
      const vb = pinPotentials.get(fuse.id + '.b')
      const voltage = va !== undefined && vb !== undefined ? Math.abs(va - vb) : 0
      if (trip) {
        metrics.set(fuse.id, {
          current: 0,
          voltage,
          power: 0,
          overloaded: true,
          overloadReason: `已过流熔断（原电流 ${formatCurrent(trip.preCurrent ?? 0)} > ${formatNum(maxI)} A）`,
          operatingState: 'blown',
          statusNote: trip.reason,
        })
      } else {
        const i = fuse.closed ? Math.abs(pass2Currents.get(fuse.id) ?? 0) : 0
        metrics.set(fuse.id, {
          current: i,
          voltage,
          power: 0,
          operatingState: fuse.closed ? 'normal' : 'off',
        })
      }
    }

    if (s.kind === 'cell') {
      const internalCurrent = supplyInternalR > 0 ? Math.abs(pass1Currents.get(internalKey) ?? 0) : 0
      const wireSum = g.wires.reduce((sum, [a, b]) => {
        if (a !== pos && b !== pos) {
          return sum
        }
        const c = pass2Currents.get(pairKey(a, b)) ?? 0
        return sum + (a === pos ? c : -c)
      }, 0)
      const totalCurrent = supplyInternalR > 0 ? internalCurrent : Math.abs(wireSum)
      const vPos = volts.get(node(pos)) ?? supplyVoltage
      const vNeg = volts.get(node(neg)) ?? 0
      const terminalV = Math.abs(vPos - vNeg)
      metrics.set(s.id, {
        voltage: terminalV,
        current: totalCurrent,
        power: terminalV * totalCurrent,
        resistance: supplyInternalR,
      })
    } else {
      const wireSum = g.wires.reduce((sum, [a, b]) => {
        if (a !== pos && b !== pos) {
          return sum
        }
        const c = pass2Currents.get(pairKey(a, b)) ?? 0
        return sum + (a === pos ? c : -c)
      }, 0)
      const totalCurrent = Math.abs(wireSum)
      metrics.set(s.id, {
        voltage: supplyVoltage,
        current: totalCurrent,
        power: supplyVoltage * totalCurrent,
      })
    }

    const seriesLoads = new Set(loads.filter(p => terminals(p).length === 2).map(p => p.id))
    const activeMetal = adjacency(activeConductor)
    const physicalLinks = adjacency([...activeConductor, ...solveEdges, { a: pos, b: neg }])
    const branchEnds = [pos, neg, ...switches.filter(p => !p.closed).flatMap(terminals)]
    for (const { a, b, loads: chain } of seriesReturns(solveEdges, node, branchEnds)) {
      const targets = chain.map(edge => edge.key)
      if (!targets.every(id => seriesLoads.has(id))) {
        continue
      }
      const parents = walk(a, activeMetal)
      // A loop attached at a single tap is a dead end. A jumper bridges two distinct taps.
      if (tracedPath(a, b, parents).filter(pin => (physicalLinks.get(pin)?.length ?? 0) >= 3).length < 2) {
        continue
      }
      const names = targets.join('、')
      for (const id of targets) {
        hint('bypass:' + id, id + '.a', id + ' 所在串联支路被短接',
          `${names} 串联，整段支路的两端被导电通路直接连通，各用电器两端电压均为零。`,
          `断开电源，检查并移除跨在 ${names} 整段支路两端的旁路导线。`)
      }
      bypassedPairs.push({ a, b, parents, targets })
    }
    for (const { a, b, parents, targets } of bypassedPairs) {
      const pins = tracedPath(a, b, parents)
      const path: string[] = []
      for (let i = 1; i < pins.length; i++) {
        const key = pairKey(pins[i - 1], pins[i])
        if (currents.has(key) && g.wires.some(([u, v]) => pairKey(u, v) === key)) {
          bypassWires.add(key)
          path.push(key)
        }
      }
      for (const id of targets) {
        const finding = findings.find(f => f.id === 'bypass:' + id)
        if (finding) {
          finding.bypassPath = path
        }
      }
    }
    if (s.kind === 'cell') {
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
            ...activeConductor.filter((e) => currents.has(e.key)),
            ...solveEdges.filter((e) => currents.has(e.key)),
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
        for (const e of activeConductor) {
          addStep(e.a, e.b)
          addStep(e.b, e.a)
        }
        for (const p of loads) {
          if (!p.closed || tripped.has(p.id) || live.has(p.id) || (diode === p && diodeDirection !== 1)) {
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
            (!part.closed && ['switch', 'lamp', 'fuse'].includes(part.kind)) ||
            tripped.has(part.id)
          const isBlockedComponent =
            (part.kind === 'voltmeter' && hasSeriesMeterFinding(part.id) && !currents.has(part.id)) ||
            part.kind === 'capacitor' ||
            (isDiode(part.kind) && diodeDirection === -1) ||
            (part.kind === 'changeover' &&
              pin === part.id + '.a' &&
              !degree.has(part.id + (part.closed ? '.b' : '.c')))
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
      ...conductor,
      ...resistiveBranches,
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
      const isDC = s.kind === 'cell'
      const meterParams = resolvedParams(meter)
      if (meter.kind === 'ammeter') {
        const rA = meterParams.internalResistance ?? 0
        const rawI = rA > 0 ? (pass1Currents.get(meter.id) ?? 0) : (pass2Currents.get(meter.id) ?? 0)
        const signedI = isDC ? rawI : Math.abs(rawI)
        const absI = Math.abs(signedI)
        if (isDC) {
          const sign = currents.get(meter.id)
          meters.set(meter.id, sign === 1 ? '正向偏转' : sign === -1 ? '反向偏转' : '无电流')
        } else {
          meters.set(meter.id, absI > 1e-9 ? '正向偏转' : '无电流')
        }
        const range = meterParams.range ?? 'auto'
        const overloaded = range !== 'auto' && absI > Number(range) + 1e-6
        const denom = range === 'auto' ? (absI > 0.6 ? 3 : 0.6) : Number(range)
        const fraction = overloaded
          ? signedI >= 0
            ? 1.15
            : -1.15
          : Math.max(-1.15, Math.min(1.15, signedI / denom))
        const display = overloaded
          ? `超量程 (${formatCurrent(signedI)})`
          : signedI < -1e-6
            ? `反向 ${formatCurrent(absI)}`
            : formatCurrent(signedI)
        metrics.set(meter.id, {
          current: absI,
          signedCurrent: signedI,
          voltage: absI * rA,
          resistance: rA,
          overloaded,
          ...(overloaded ? { overloadReason: `超出 0–${range} A 量程` } : {}),
          meterDisplay: display,
          meterFraction: fraction,
        })
        if (overloaded) {
          hint(
            'overrange:' + meter.id,
            a,
            '电流表超量程',
            `${meter.name} 实测电流 ${formatCurrent(absI)}，超过当前所选 0–${range} A 量程。`,
            '断开开关换用更大量程，或增大回路电阻后重新测量。'
          )
        }
      } else if (meter.kind === 'voltmeter') {
        const rawDiff = va !== undefined && vb !== undefined ? va - vb : 0
        const signedV = Math.abs(rawDiff) < 1e-7 ? 0 : isDC ? rawDiff : Math.abs(rawDiff)
        const absV = Math.abs(signedV)
        if (node(a) === node(b)) {
          meters.set(meter.id, '无电压')
        } else if (va !== undefined && vb !== undefined) {
          meters.set(
            meter.id,
            absV === 0 ? '无电压' : !isDC || signedV > 0 ? '有电压' : '反向偏转'
          )
        }
        const rV = meterParams.internalResistance
        const range = meterParams.range ?? 'auto'
        const overloaded = range !== 'auto' && absV > Number(range) + 1e-6
        const denom = range === 'auto' ? (absV > 3 ? 15 : 3) : Number(range)
        const fraction = overloaded
          ? signedV >= 0
            ? 1.15
            : -1.15
          : Math.max(-1.15, Math.min(1.15, signedV / denom))
        const display = overloaded
          ? `超量程 (${formatVoltage(signedV)})`
          : signedV < -1e-6
            ? `反向 ${formatVoltage(absV)}`
            : formatVoltage(signedV)
        metrics.set(meter.id, {
          voltage: absV,
          signedVoltage: signedV,
          current: rV && rV > 0 ? absV / rV : 0,
          ...(rV && rV > 0 ? { resistance: rV } : {}),
          overloaded,
          ...(overloaded ? { overloadReason: `超出 0–${range} V 量程` } : {}),
          meterDisplay: display,
          meterFraction: fraction,
        })
        if (overloaded) {
          hint(
            'overrange:' + meter.id,
            a,
            '电压表超量程',
            `${meter.name} 实测电压 ${formatVoltage(absV)}，超过当前所选 0–${range} V 量程。`,
            '断开开关换用 0–15 V 量程或降低电源电压。'
          )
        }
      } else {
        const rG = effectiveResistance(meter) ?? 10
        const maxMa = meterParams.maxCurrent ?? 3
        const rawI = pass1Currents.get(meter.id) ?? 0
        const signedI = isDC ? rawI : Math.abs(rawI)
        const absI = Math.abs(signedI)
        if (isDC) {
          const sign = currents.get(meter.id)
          meters.set(meter.id, sign === 1 ? '正向偏转' : sign === -1 ? '反向偏转' : '无电流')
        } else {
          meters.set(meter.id, absI > 1e-9 ? '正向偏转' : '无电流')
        }
        const ma = signedI * 1000
        const overloaded = Math.abs(ma) > maxMa + 1e-6
        const display =
          (signedI < -1e-6 ? '反向 ' : '') +
          (Math.abs(ma) > 0 && Math.abs(ma) < 0.1
            ? `${formatNum(Math.abs(ma) * 1000, 1)} μA`
            : `${formatNum(Math.abs(ma), 2)} mA`)
        metrics.set(meter.id, {
          current: absI,
          signedCurrent: signedI,
          voltage: absI * rG,
          resistance: rG,
          overloaded,
          ...(overloaded ? { overloadReason: `超过满偏电流 ${formatNum(maxMa)} mA` } : {}),
          meterDisplay: display,
          meterFraction: Math.max(-1.15, Math.min(1.15, ma / maxMa)),
        })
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
        return emptyResult()
      }
      if (!open && diode && diodeDirection === -1) {
        hint(
          'reverse:' + diode.id,
          diode.id + '.a',
          '二极管反向截止',
          diode.id + ' 的阴极接在高电势侧，这条支路没有电流。',
          '若要让它正向导通，断开开关，对调二极管的两根引线。'
        )
        return emptyResult()
      }
      if (!open && g.parts.some((p) => p.kind === 'capacitor')) {
        return emptyResult()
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
  return emptyResult()
}
