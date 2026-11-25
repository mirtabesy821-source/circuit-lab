import { isSupply, pairKey, terminals, type CircuitGraph, type Wire } from './editorGraph.js'
import { diagramOnly } from './teachingParts.js'

export type Finding = { id: string; pin: string; title: string; reason: string; correction: string }
type Edge = { a: string; b: string; weight: number; key: string }

function adjacency(edges: Edge[]) {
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
function walk(start: string, neighbors: Map<string, string[]>) {
  const parents = new Map<string, string>([[start, start]])
  const queue = [start]
  for (let i = 0; i < queue.length; i++) {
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
function currentDirections(edges: Edge[], positive: string, negative: string) {
  const directions = new Map<string, 1 | -1>()
  const reachable = walk(positive, adjacency(edges))
  if (!reachable.has(negative)) {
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
  const volts = new Map([
    [positive, 1],
    [negative, 0],
  ])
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
function metalEdges(g: CircuitGraph): Edge[] {
  const wires = g.wires.map(([a, b]) => ({ a, b, key: pairKey(a, b), weight: 1000 }))
  for (const p of g.parts) {
    if ((p.kind === 'switch' && p.closed) || p.kind === 'changeover') {
      wires.push({ a: p.id + '.a', b: p.id + (p.closed ? '.b' : '.c'), key: p.id, weight: 1000 })
    }
    if (p.kind === 'rheostat') {
      wires.push({ a: p.id + '.c', b: p.id + '.d', key: p.id, weight: 1000 })
    }
  }
  return wires
}
export function inspectCircuit(g: CircuitGraph) {
  if (diagramOnly(g.parts)) {
    const findings: Finding[] = []
    const wired = new Set(g.wires.flat())
    const metal = adjacency(metalEdges(g))
    const sources = g.parts.filter(isSupply)
    const dc =
      sources.length === 1 && sources[0].kind === 'cell' ? terminals(sources[0]) : undefined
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
        } else if (terminals(p).length === 2 && p.kind !== 'switch') {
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
    return { findings, live: new Set<string>(), directions: new Map<string, 1 | -1>() }
  }
  return inspect(g, true)
}

function inspect(g: CircuitGraph, suggestWire: boolean) {
  const findings: Finding[] = []
  let live = new Set<string>()
  let directions = new Map<string, 1 | -1>()
  const sources = g.parts.filter(isSupply)
  const hint = (id: string, pin: string, title: string, reason: string, correction: string) =>
    findings.push({ id, pin, title, reason, correction })
  if (!g.parts.length) {
    return { findings, live, directions }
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
    return { findings, live, directions }
  }
  const s = sources[0],
    [pos, neg] = terminals(s)
  const conductor = metalEdges(g)
  const loads = g.parts.filter(
    (p) => !isSupply(p) && p.kind !== 'switch' && p.kind !== 'junction' && p.kind !== 'changeover'
  )
  const switches = g.parts.filter((p) => p.kind === 'switch')
  const metal = adjacency(conductor)
  const trace = walk(pos, metal)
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
    const wire = bypassRoute(pos, neg, trace)
    hint(
      'short:' + s.id,
      wire?.[1] ?? neg,
      '电源短路',
      '电源两端之间存在只经过导线或闭合开关的路径。',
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
    for (const pin of terminals(p)) {
      const count = degree.get(pin) ?? 0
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
  for (const p of loads) {
    const [a, b] = terminals(p),
      parents = walk(a, metal)
    if (parents.has(b)) {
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
    const loadEdges = loads
      .filter((p) => p.closed)
      .map((p) => ({ a: p.id + '.a', b: p.id + '.b', key: p.id, weight: 1 }))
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
    const powered = currentDirections(
      loadEdges.map((e) => ({ ...e, a: node(e.a), b: node(e.b) })),
      node(pos),
      node(neg)
    )
    const edges = [...conductor, ...loadEdges]
    const currents = currentDirections(
      [...conductor, ...loadEdges.filter((e) => powered.has(e.key))],
      pos,
      neg
    )
    live = new Set(currents.keys())
    if (s.kind === 'cell') {
      directions = currents
    }
    if (live.size) {
      live.add(s.id)
    }
    const possible = adjacency([
      ...edges,
      ...switches
        .filter((p) => !p.closed)
        .map((p) => ({ a: p.id + '.a', b: p.id + '.b', key: p.id, weight: 1000 })),
    ])
    const attached = walk(pos, possible),
      other = walk(neg, possible)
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
        !powered.has(p.id) &&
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
    if (!findings.length && !live.size) {
      const selector = g.parts.find((p) => p.kind === 'changeover')
      const open = g.parts.find((p) => !p.closed && (p.kind === 'switch' || p.kind === 'lamp'))
      if (selector && !open) {
        hint(
          'selector:' + selector.id,
          selector.id + '.a',
          '当前掷位未接通负载',
          '按当前掷位沿公共端追踪，没有经过负载的闭合回路。',
          '核对两个掷端对应的导线，再拨动开关观察。'
        )
        return { findings, live, directions }
      }
      hint(
        open ? 'open:' + open.id : 'no-loop',
        open ? open.id + '.a' : pos,
        open ? '回路断开' : '缺少工作通路',
        open
          ? `${open.name}处于${open.kind === 'switch' ? '断开' : '取下'}状态，目前没有经过负载的闭合通路。`
          : '当前接线没有经过用电器返回电源的工作通路。',
        open
          ? `检查其他连接后，${open.kind === 'switch' ? '闭合' : '装回'} ${open.id}，再检查通路。`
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
  return { findings, live, directions }
}
