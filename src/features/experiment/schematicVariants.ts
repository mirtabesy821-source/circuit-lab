import { LEFT_RAIL, RIGHT_RAIL, VIEW_WIDTH, rowY, type Point } from './board.js'
import {
  isSupply,
  labelsOnWires,
  newPiece,
  partInsets,
  terminals,
  type CircuitGraph,
  type Piece,
  type Wire,
} from './editorGraph.js'
import { compactCircuitLayout, layoutTextbookCircuit } from './textbookLayout.js'
import { routeCircuit } from './wireRoute.js'

export type SchematicVariant = {
  id: string
  label: string
  description: string
  graph: CircuitGraph
}

type Net = { devices: Piece[]; junctions: Piece[] }
type Step = { part: Piece; left: Net; right: Net; reversed: boolean }
type ShuntVoltmeter = { meter: Piece; target: Piece }

function readNets(graph: CircuitGraph) {
  const neighbors = Object.fromEntries(
    graph.parts.flatMap((p) => terminals(p).map((pin) => [pin, [] as string[]] as const))
  )
  for (const [a, b] of graph.wires) {
    if (!neighbors[a] || !neighbors[b]) {
      return undefined
    }
    neighbors[a].push(b)
    neighbors[b].push(a)
  }
  const netAt: Record<string, Net> = Object.create(null)
  for (const pin of Object.keys(neighbors)) {
    if (netAt[pin]) {
      continue
    }
    const net: Net = { devices: [], junctions: [] }
    const queue = [pin]
    netAt[pin] = net
    for (const member of queue) {
      for (const other of neighbors[member]) {
        if (!netAt[other]) {
          queue.push(other)
          netAt[other] = net
        }
      }
    }
  }
  for (const p of graph.parts) {
    const [a, b] = terminals(p)
    const left = netAt[a]
    if (p.kind === 'junction') {
      if (neighbors[a].length < 2) {
        return undefined
      }
      left.junctions.push(p)
    } else {
      const right = netAt[b]
      if (left === right) {
        return undefined
      }
      left.devices.push(p)
      right.devices.push(p)
    }
  }
  return netAt
}

const reverseStepRow = (row: Step[]): Step[] =>
  [...row].reverse().map((s) => ({
    part: s.part,
    left: s.right,
    right: s.left,
    reversed: !s.reversed,
  }))

function analyzeSeriesParallel(graph: CircuitGraph) {
  const devices = graph.parts.filter((p) => p.kind !== 'junction')
  const supplies = devices.filter(isSupply)
  if (supplies.length !== 1 || devices.length < 2 || devices.some((p) => terminals(p).length !== 2)) {
    return undefined
  }
  const netAt = readNets(graph)
  if (!netAt) {
    return undefined
  }
  const findShunts = (): ShuntVoltmeter[] => {
    const paired: ShuntVoltmeter[] = []
    const used = new Set<string>()
    for (const v of devices) {
      if (v.kind !== 'voltmeter') {
        continue
      }
      const va = netAt[v.id + '.a'],
        vb = netAt[v.id + '.b']
      const candidates = devices.filter((d) => {
        if (isSupply(d) || d.kind === 'switch' || d.kind === 'voltmeter') {
          return false
        }
        const da = netAt[d.id + '.a'],
          db = netAt[d.id + '.b']
        return (da === va && db === vb) || (da === vb && db === va)
      })
      if (candidates.length === 1 && !used.has(candidates[0].id)) {
        used.add(candidates[0].id)
        paired.push({ meter: v, target: candidates[0] })
      }
    }
    return paired
  }
  const extract = (coreDevices: Piece[], coreNetAt: Record<string, Net>) => {
    const nets = [...new Set(Object.values(coreNetAt))]
    if (nets.some((n) => n.devices.length < 2)) {
      return undefined
    }
    const hubs = nets.filter((n) => n.devices.length > 2)
    const visited = new Set<Piece>()
    const trace = (start: Net, first: Piece, end: Net) => {
      const row: Step[] = []
      let from = start,
        part = first
      while (!visited.has(part)) {
        visited.add(part)
        const a = coreNetAt[part.id + '.a'],
          b = coreNetAt[part.id + '.b']
        const to = from === a ? b : a
        row.push({ part, left: from, right: to, reversed: from === b })
        if (to === end) {
          return row
        }
        if (to.devices.length !== 2) {
          return undefined
        }
        from = to
        part = to.devices[0] === part ? to.devices[1] : to.devices[0]
      }
      return undefined
    }
    const supply = supplies[0]
    const pos = coreNetAt[supply.id + '.a'],
      neg = coreNetAt[supply.id + '.b']
    if (hubs.length === 0) {
      visited.add(supply)
      const first = pos.devices[0] === supply ? pos.devices[1] : pos.devices[0]
      const loop = trace(pos, first, neg)
      if (!loop || visited.size !== coreDevices.length) {
        return undefined
      }
      return { kind: 'series' as const, loop, supply, pos, neg }
    }
    if (hubs.length !== 2 || hubs[0].devices.length !== hubs[1].devices.length) {
      return undefined
    }
    const branches: Step[][] = []
    let supplyRow: Step[] | undefined
    for (const part of hubs[0].devices) {
      const row = trace(hubs[0], part, hubs[1])
      if (!row) {
        return undefined
      }
      if (row.some((s) => s.part === supply)) {
        supplyRow = row
      } else {
        branches.push(row)
      }
    }
    if (!supplyRow || visited.size !== coreDevices.length) {
      return undefined
    }
    const rowAnchor = (row: Step[]) => row.find((s) => s.part.kind === 'lamp')?.part ?? row[0].part
    branches.sort((a, b) => {
      const p = rowAnchor(a),
        q = rowAnchor(b)
      return p.y - q.y || p.id.localeCompare(q.id, 'en', { numeric: true })
    })
    const flipRows = supplyRow.some((s) => s.part === supply && s.reversed)
    return {
      kind: 'parallel' as const,
      branches: flipRows ? branches.map(reverseStepRow) : branches,
      supplyRow: flipRows ? reverseStepRow(supplyRow) : supplyRow,
      supply,
    }
  }

  let shunts = findShunts()
  let parsed
  if (shunts.length > 0) {
    const meterSet = new Set(shunts.map((s) => s.meter))
    const coreDevices = devices.filter((d) => !meterSet.has(d))
    const cloned = new Map<Net, Net>()
    for (const net of new Set(Object.values(netAt))) {
      cloned.set(net, {
        devices: net.devices.filter((d) => !meterSet.has(d)),
        junctions: net.junctions,
      })
    }
    const coreNetAt: Record<string, Net> = Object.create(null)
    for (const [pin, net] of Object.entries(netAt)) {
      const id = pin.slice(0, pin.indexOf('.'))
      if (shunts.some((s) => s.meter.id === id)) {
        continue
      }
      const mapped = cloned.get(net)
      if (mapped) {
        coreNetAt[pin] = mapped
      }
    }
    parsed = extract(coreDevices, coreNetAt)
    if (!parsed) {
      shunts = []
    }
  }
  if (!parsed) {
    parsed = extract(devices, netAt)
  }
  return parsed ? { ...parsed, shunts, netAt } : undefined
}

function pinPartitions(graph: CircuitGraph, trackedPins: string[]) {
  const neighbors = new Map<string, string[]>()
  for (const p of graph.parts) {
    for (const pin of terminals(p)) {
      neighbors.set(pin, [])
    }
  }
  for (const [a, b] of graph.wires) {
    neighbors.get(a)?.push(b)
    neighbors.get(b)?.push(a)
  }
  const visited = new Set<string>()
  const groups: string[] = []
  const trackedSet = new Set(trackedPins)
  for (const pin of trackedPins) {
    if (visited.has(pin)) {
      continue
    }
    const queue = [pin]
    visited.add(pin)
    for (const cur of queue) {
      for (const next of neighbors.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.add(next)
          queue.push(next)
        }
      }
    }
    groups.push(queue.filter((q) => trackedSet.has(q)).sort().join(','))
  }
  return groups.sort().join('|')
}

function sameElectricalNets(candidate: CircuitGraph, original: CircuitGraph) {
  const origDevices = original.parts.filter((p) => p.kind !== 'junction')
  const candDevices = candidate.parts.filter((p) => p.kind !== 'junction')
  if (origDevices.length !== candDevices.length) {
    return false
  }
  const candMap = new Map(candDevices.map((p) => [p.id, p]))
  for (const p of origDevices) {
    const q = candMap.get(p.id)
    if (!q || q.kind !== p.kind) {
      return false
    }
  }
  const tracked = origDevices.flatMap(terminals)
  return pinPartitions(candidate, tracked) === pinPartitions(original, tracked)
}

function visualSignature(graph: CircuitGraph) {
  return graph.parts
    .filter((p) => p.kind !== 'junction')
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((p) => `${p.id}@${Math.round(p.x)},${Math.round(p.y)},${p.rotation ?? 0},${p.flipped ? 1 : 0}`)
    .join(';')
}

function structuralSignature(graph: CircuitGraph): string {
  const devices = graph.parts
    .filter((p) => p.kind !== 'junction')
    .sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
  const rows: Piece[][] = []
  for (const part of devices) {
    const last = rows[rows.length - 1]
    if (last && Math.abs(part.y - last[0].y) <= 24) {
      last.push(part)
    } else {
      rows.push([part])
    }
  }
  return rows
    .map((row) =>
      row
        .sort((a, b) => a.x - b.x || a.id.localeCompare(b.id))
        .map((p) => `${p.id}:${p.rotation ?? 0}:${p.flipped ? 1 : 0}`)
        .join(',')
    )
    .join('|')
}

function finalizeVariant(
  original: CircuitGraph,
  parts: Piece[],
  wires: Wire[],
  shunts: ShuntVoltmeter[],
  netAt: Record<string, Net>
): CircuitGraph {
  const moved: Record<string, Piece> = Object.fromEntries(parts.map((p) => [p.id, p]))
  const finalWires = [...wires]
  for (const { meter, target } of shunts) {
    const t = moved[target.id]
    if (!t) {
      return original
    }
    if (t.rotation === 270) {
      const topPin = target.id + (t.flipped ? '.a' : '.b')
      const botPin = target.id + (t.flipped ? '.b' : '.a')
      const topNet = netAt[topPin]
      const meterFlipped = netAt[meter.id + '.a'] === topNet
      const mx = t.x + 76 <= VIEW_WIDTH - 42 ? t.x + 76 : t.x - 76
      moved[meter.id] = {
        ...meter,
        x: mx,
        y: t.y,
        rotation: 270,
        flipped: meterFlipped || undefined,
      }
      const mTopPin = meter.id + (meterFlipped ? '.a' : '.b')
      const mBotPin = meter.id + (meterFlipped ? '.b' : '.a')
      finalWires.push([mTopPin, topPin], [mBotPin, botPin])
    } else {
      const leftPin = target.id + (t.flipped ? '.b' : '.a')
      const rightPin = target.id + (t.flipped ? '.a' : '.b')
      const leftNet = netAt[leftPin]
      const vFlipped = netAt[meter.id + '.a'] !== leftNet
      const placeBelow = t.y < 100
      moved[meter.id] = {
        ...meter,
        x: t.x,
        y: placeBelow ? t.y + 68 : t.y - 68,
        rotation: undefined,
        flipped: vFlipped || undefined,
      }
      const vLeftPin = meter.id + (vFlipped ? '.b' : '.a')
      const vRightPin = meter.id + (vFlipped ? '.a' : '.b')
      finalWires.push([vLeftPin, leftPin], [vRightPin, rightPin])
    }
  }
  const orderedParts = parts.map((p) => moved[p.id] ?? p)
  for (const { meter } of shunts) {
    if (!orderedParts.some((p) => p.id === meter.id)) {
      orderedParts.push(moved[meter.id])
    }
  }
  return {
    ...original,
    parts: orderedParts,
    wires: finalWires,
    ...(original.currentLabels
      ? { currentLabels: labelsOnWires(original.currentLabels, finalWires) }
      : {}),
  }
}

function buildRowLayout(
  original: CircuitGraph,
  rows: Step[][],
  shunts: ShuntVoltmeter[],
  netAt: Record<string, Net>,
  reverseHorizontal = false
): CircuitGraph {
  const orderedRows = reverseHorizontal ? rows.map(reverseStepRow) : rows
  const columns = Math.max(...orderedRows.map((r) => r.length))
  const spacing = 156
  const railSpan = Math.max(RIGHT_RAIL - LEFT_RAIL, 200 + spacing * (columns - 1))
  const shuntedIds = new Set(shunts.map((s) => s.target.id))
  const rowHeights: number[] = []
  for (let r = 0; r < orderedRows.length; r++) {
    const hasShunt = orderedRows[r].some((s) => shuntedIds.has(s.part.id))
    if (r === 0) {
      rowHeights.push(rowY(0) + (hasShunt ? 40 : 0))
    } else {
      rowHeights.push(rowHeights[r - 1] + 98 + (hasShunt ? 72 : 0))
    }
  }
  const parts: Piece[] = []
  const wires: Wire[] = []
  let nextJ = 1
  const addJ = (x: number, y: number) => {
    const p = newPiece('junction', 'JV' + nextJ++, { x, y })
    parts.push(p)
    return p.id + '.a'
  }
  const leftPins = rowHeights.map((y) => addJ(LEFT_RAIL, y))
  const rightPins = rowHeights.map((y) => addJ(LEFT_RAIL + railSpan, y))
  for (let r = 1; r < rowHeights.length; r++) {
    wires.push([leftPins[r - 1], leftPins[r]], [rightPins[r - 1], rightPins[r]])
  }
  orderedRows.forEach((row, r) => {
    const y = rowHeights[r]
    const slots = row.length === columns ? columns : row.length
    const firstX = LEFT_RAIL + (railSpan - spacing * (slots - 1)) / 2
    let prev = leftPins[r]
    row.forEach(({ part, reversed }, col) => {
      const x = firstX + spacing * col
      parts.push({ ...part, x, y, rotation: undefined, flipped: reversed || undefined })
      wires.push([prev, part.id + (reversed ? '.b' : '.a')])
      prev = part.id + (reversed ? '.a' : '.b')
    })
    wires.push([prev, rightPins[r]])
  })
  return finalizeVariant(original, parts, wires, shunts, netAt)
}

function buildVerticalParallel(
  original: CircuitGraph,
  columns: Step[][],
  shunts: ShuntVoltmeter[],
  netAt: Record<string, Net>
): CircuitGraph {
  const maxRows = Math.max(...columns.map((c) => c.length))
  const topY = 58
  const stepY = 98
  const botY = topY + stepY * (maxRows + 1)
  const colSpacing = columns.length <= 3 ? 132 : 108
  const totalSpan = Math.max(260, colSpacing * (columns.length - 1))
  const startX = Math.max(66, Math.round((VIEW_WIDTH - totalSpan) / 2))
  const parts: Piece[] = []
  const wires: Wire[] = []
  let nextJ = 1
  const addJ = (x: number, y: number) => {
    const p = newPiece('junction', 'JV' + nextJ++, { x, y })
    parts.push(p)
    return p.id + '.a'
  }
  const topPins = columns.map((_, c) => addJ(startX + colSpacing * c, topY))
  const botPins = columns.map((_, c) => addJ(startX + colSpacing * c, botY))
  for (let c = 1; c < columns.length; c++) {
    wires.push([topPins[c - 1], topPins[c]], [botPins[c - 1], botPins[c]])
  }
  columns.forEach((col, c) => {
    const x = startX + colSpacing * c
    const spanY = stepY * (col.length + 1)
    const offsetY = (botY - topY - spanY) / 2
    let prev = topPins[c]
    col.forEach(({ part, reversed }, r) => {
      const y = Math.round(topY + offsetY + stepY * (r + 1))
      // rotation=270: flipped=!reversed puts entry pin at top (0,-38) and exit at bottom (0,+38).
      parts.push({ ...part, x, y, rotation: 270, flipped: !reversed || undefined })
      wires.push([prev, part.id + (reversed ? '.b' : '.a')])
      prev = part.id + (reversed ? '.a' : '.b')
    })
    wires.push([prev, botPins[c]])
  })
  return finalizeVariant(original, parts, wires, shunts, netAt)
}

function buildSeriesPerimeter(
  original: CircuitGraph,
  loop: Step[],
  supply: Piece,
  shunts: ShuntVoltmeter[],
  netAt: Record<string, Net>
): CircuitGraph | undefined {
  // Full cycle starting from supply: supply (.b -> .a) -> loop[0] -> ... -> loop[n-1] -> supply (.b).
  const fullLoop: Step[] = [
    { part: supply, left: netAt[supply.id + '.b'], right: netAt[supply.id + '.a'], reversed: true },
    ...loop,
  ]
  if (fullLoop.length < 3 || fullLoop.length > 6) {
    return undefined
  }
  const slots: { x: number; y: number; rotation?: 270; dir: 'right' | 'down' | 'left' | 'up' }[] =
    fullLoop.length === 3
      ? [
          { x: 230, y: 265, dir: 'left' },
          { x: 86, y: 165, rotation: 270, dir: 'up' },
          { x: 230, y: 78, dir: 'right' },
        ]
      : fullLoop.length === 4
        ? [
            { x: 230, y: 265, dir: 'left' },
            { x: 86, y: 170, rotation: 270, dir: 'up' },
            { x: 230, y: 78, dir: 'right' },
            { x: 374, y: 170, rotation: 270, dir: 'down' },
          ]
        : [
            { x: 230, y: 275, dir: 'left' },
            { x: 82, y: 175, rotation: 270, dir: 'up' },
            { x: 162, y: 78, dir: 'right' },
            { x: 300, y: 78, dir: 'right' },
            { x: 378, y: 175, rotation: 270, dir: 'down' },
          ]
  const ordered =
    fullLoop.length === 3
      ? [fullLoop[0], fullLoop[1], fullLoop[2]]
      : fullLoop.length === 4
        ? [fullLoop[2], fullLoop[3], fullLoop[0], fullLoop[1]]
        : [fullLoop[3], fullLoop[4], fullLoop[0], fullLoop[1], fullLoop[2]]
  if (ordered.length > slots.length) {
    return undefined
  }
  const parts: Piece[] = []
  const entryPin = (step: Step) => step.part.id + (step.reversed ? '.b' : '.a')
  const exitPin = (step: Step) => step.part.id + (step.reversed ? '.a' : '.b')
  ordered.forEach((step, idx) => {
    const slot = slots[idx]
    let flipped: boolean | undefined
    if (slot.dir === 'right') {
      flipped = step.reversed || undefined
    } else if (slot.dir === 'left') {
      flipped = !step.reversed || undefined
    } else if (slot.dir === 'down') {
      flipped = !step.reversed || undefined
    } else {
      flipped = step.reversed || undefined
    }
    parts.push({ ...step.part, x: slot.x, y: slot.y, rotation: slot.rotation, flipped })
  })
  const wires: Wire[] = ordered.map((step, idx) => [
    exitPin(step),
    entryPin(ordered[(idx + 1) % ordered.length]),
  ])
  return finalizeVariant(original, parts, wires, shunts, netAt)
}

function mirrorHorizontal(graph: CircuitGraph): CircuitGraph {
  const xs = graph.parts.map((p) => p.x)
  const centerX = (Math.min(...xs) + Math.max(...xs)) / 2
  const parts = graph.parts.map((p) => {
    const x = Math.round(2 * centerX - p.x)
    if (p.kind === 'junction') {
      return { ...p, x }
    }
    // rotation=270 元件端口在上下方向（x 偏移为 0），镜像无需翻转；水平元件水平翻转保持端口位置。
    return p.rotation === 270 ? { ...p, x } : { ...p, x, flipped: !p.flipped || undefined }
  })
  return { ...graph, parts }
}

function isCleanRoute(points: Point[]): boolean {
  const segCount = points.length - 1
  if (segCount > 4) {
    return false
  }
  const segments = points.slice(1).map((b, i) => ({ a: points[i], b }))
  for (let i = 0; i <= segments.length - 3; i++) {
    const s0 = segments[i]
    const s1 = segments[i + 1]
    const s2 = segments[i + 2]
    const dx0 = s0.b.x - s0.a.x
    const dy0 = s0.b.y - s0.a.y
    const dx2 = s2.b.x - s2.a.x
    const dy2 = s2.b.y - s2.a.y
    const len1 = Math.abs(s1.b.x - s1.a.x) + Math.abs(s1.b.y - s1.a.y)
    if (
      ((dx0 !== 0 && dx2 !== 0 && dx0 * dx2 < 0) || (dy0 !== 0 && dy2 !== 0 && dy0 * dy2 < 0)) &&
      len1 <= 36
    ) {
      return false
    }
  }
  if (points.length >= 2) {
    const first = points[0]
    const last = points[points.length - 1]
    const direct = Math.abs(last.x - first.x) + Math.abs(last.y - first.y)
    const totalLen = segments.reduce(
      (sum, s) => sum + Math.abs(s.b.x - s.a.x) + Math.abs(s.b.y - s.a.y),
      0
    )
    if (direct >= 40 && totalLen > direct * 2.5 + 110) {
      return false
    }
  }
  return true
}

function acceptVariant(candidate: CircuitGraph | undefined, original: CircuitGraph): candidate is CircuitGraph {
  if (!candidate || candidate.parts.length > 80 || candidate.wires.length > 180) {
    return false
  }
  if (!sameElectricalNets(candidate, original)) {
    return false
  }
  const h = Math.max(
    320,
    ...candidate.parts.map((p) => p.y + partInsets(p.kind, p.rotation).bottom)
  )
  const w = Math.max(
    VIEW_WIDTH,
    ...candidate.parts.map((p) => p.x + partInsets(p.kind, p.rotation).right)
  )
  const routed = routeCircuit(candidate.parts, candidate.wires, h, w)
  return (
    !routed.crowded &&
    routed.routes.every((r) => r.full === r.visible && isCleanRoute(r.points))
  )
}

function isAlreadyLayeredTextbook(parsed: ReturnType<typeof analyzeSeriesParallel>): boolean {
  if (!parsed) {
    return false
  }
  let logicalRows: Step[][]
  if (parsed.kind === 'parallel') {
    logicalRows = [...parsed.branches, parsed.supplyRow]
  } else {
    const first = parsed.loop.findIndex((s) => s.part.kind !== 'switch')
    const last = parsed.loop.findLastIndex((s) => s.part.kind !== 'switch')
    if (first < 0) {
      return false
    }
    const loadRow = parsed.loop.slice(first, last + 1)
    const supplyRow: Step[] = [
      ...parsed.loop.slice(0, first),
      { part: parsed.supply, left: parsed.pos, right: parsed.neg, reversed: false },
      ...parsed.loop.slice(last + 1),
    ]
    logicalRows = [loadRow, supplyRow]
  }
  if (logicalRows.length < 2) {
    return false
  }
  const rowYs: number[] = []
  for (const row of logicalRows) {
    if (row.some((s) => Boolean(s.part.rotation))) {
      return false
    }
    const ys = row.map((s) => s.part.y)
    if (Math.max(...ys) - Math.min(...ys) > 24) {
      return false
    }
    rowYs.push(ys[0])
  }
  const supplyY = rowYs[rowYs.length - 1]
  const sortedYs = [...rowYs].sort((a, b) => a - b)
  for (let i = 1; i < sortedYs.length; i++) {
    if (sortedYs[i] - sortedYs[i - 1] <= 24) {
      return false
    }
  }
  return supplyY === sortedYs[0] || supplyY === sortedYs[sortedYs.length - 1]
}

/** Generate curated, textbook-quality equivalent schematic drawing variants for student practice. */
export function generateSchematicVariants(graph: CircuitGraph): SchematicVariant[] {
  const variants: SchematicVariant[] = [
    {
      id: 'standard',
      label: '标准画法',
      description: '当前电路图标准画法',
      graph,
    },
  ]
  if (
    graph.parts.some((p) => p.auxiliary) ||
    graph.parts.filter((p) => p.kind !== 'junction').length < 2 ||
    graph.wires.length < 2
  ) {
    return variants
  }
  const seen = new Set<string>([visualSignature(graph)])
  const seenStructures = new Set<string>([structuralSignature(graph)])
  const pushIfValid = (id: string, label: string, description: string, candidate?: CircuitGraph) => {
    if (!acceptVariant(candidate, graph)) {
      return false
    }
    const sig = visualSignature(candidate)
    const structSig = structuralSignature(candidate)
    if (seen.has(sig) || seenStructures.has(structSig)) {
      return false
    }
    seen.add(sig)
    seenStructures.add(structSig)
    variants.push({ id, label, description, graph: candidate })
    return true
  }

  const parsed = analyzeSeriesParallel(graph)
  const cleanSource = { ...graph, changes: undefined, focus: undefined, explanation: undefined }
  const textbook = layoutTextbookCircuit(cleanSource)
  let textbookCandidate: CircuitGraph | undefined
  if (!isAlreadyLayeredTextbook(parsed) && textbook !== cleanSource) {
    const candidate: CircuitGraph = {
      ...graph,
      parts: textbook.parts,
      wires: textbook.wires,
    }
    if (
      pushIfValid(
        'textbook_clean',
        '标准分层画法',
        '按教材标准水平分层母线展开的等效电路图。',
        candidate
      )
    ) {
      textbookCandidate = candidate
      variants[0].label = '原图画法'
      variants[0].description = '当前电路原图画法'
    }
  }

  if (parsed) {
    if (parsed.kind === 'series') {
      pushIfValid(
        'perimeter_loop',
        '四边环绕画法',
        '将串联元件分布到矩形四条边上（含竖向摆放），锻炼顺流追踪能力。',
        buildSeriesPerimeter(graph, parsed.loop, parsed.supply, parsed.shunts, parsed.netAt)
      )
      const first = parsed.loop.findIndex((s) => s.part.kind !== 'switch')
      const last = parsed.loop.findLastIndex((s) => s.part.kind !== 'switch')
      if (first >= 0) {
        const loadRow = parsed.loop.slice(first, last + 1)
        const supplyRow: Step[] = [
          ...reverseStepRow(parsed.loop.slice(0, first)),
          {
            part: parsed.supply,
            left: parsed.pos,
            right: parsed.neg,
            reversed: false,
          },
          ...reverseStepRow(parsed.loop.slice(last + 1)),
        ]
        pushIfValid(
          'top_supply_flipped',
          '电源置顶换向',
          '电源移至上方并水平反转正负极朝向，观察电流方向变化。',
          buildRowLayout(graph, [supplyRow, loadRow], parsed.shunts, parsed.netAt, true)
        )
      }
    } else {
      const { branches, supplyRow } = parsed
      if (branches.length >= 2) {
        const mid = Math.ceil(branches.length / 2)
        const centeredRows = [...branches.slice(0, mid), supplyRow, ...branches.slice(mid)]
        pushIfValid(
          'center_supply',
          '电源居中画法',
          '把电源干路放到中间行、用电器支路分列上下两侧（高频变形考法）。',
          buildRowLayout(graph, centeredRows, parsed.shunts, parsed.netAt, false)
        )
      }
      pushIfValid(
        'vertical_branches',
        '竖排支路画法',
        '改为上下水平母线与左右竖向支路并排布局，练习识别上下分流汇流点。',
        buildVerticalParallel(
          graph,
          [...branches, supplyRow],
          parsed.shunts,
          parsed.netAt
        )
      )
      pushIfValid(
        'top_supply_reversed',
        '电源置顶换向',
        '电源干路移至最上方并水平镜像反转支路次序。',
        buildRowLayout(
          graph,
          [supplyRow, ...[...branches].reverse()],
          parsed.shunts,
          parsed.netAt,
          true
        )
      )
    }
  }

  // Fallback transforms only for mixed/rheostat/multiport topologies or when no structured variant applied.
  if (!parsed || variants.length === 1) {
    let mirrorBase = textbookCandidate ?? graph
    if (!textbookCandidate && textbook === cleanSource) {
      const compacted = compactCircuitLayout(cleanSource)
      if (
        compacted !== cleanSource &&
        pushIfValid('compact_clean', '紧凑整理画法', '紧凑整理后的等效电路图。', compacted)
      ) {
        mirrorBase = compacted
      }
    }
    pushIfValid(
      'horizontal_mirror',
      '左右镜像画法',
      '将整张电路图左右水平镜像，改变电流顺逆时针视觉方向。',
      mirrorHorizontal(mirrorBase)
    )
  }

  return variants
}
