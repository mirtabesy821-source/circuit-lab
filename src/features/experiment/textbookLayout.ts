import { LEFT_RAIL, PIN, RIGHT_RAIL, VIEW_WIDTH, rowY } from './board.js'
import {
  editablePosition,
  isSupply,
  labelsOnWires,
  newPiece,
  pairKey,
  terminals,
  type CircuitGraph,
  type Piece,
  type Wire,
} from './editorGraph.js'
import { routeCircuit } from './wireRoute.js'

type Net = { devices: Piece[]; junctions: Piece[] }
type Step = { part: Piece; left: Net; right: Net; reversed: boolean }
type ShuntVoltmeter = { meter: Piece; target: Piece }

// A wire-connected net keeps its identity even when its drawing gains a bend or a bus tap.
function readNets(graph: CircuitGraph) {
  const neighbors = Object.fromEntries(
    graph.parts.flatMap((p) => terminals(p).map((pin) => [pin, [] as string[]] as const))
  )
  for (const [a, b] of graph.wires) {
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
      const adjacent = neighbors[member]
      for (const other of adjacent) {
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
        return
      }
      left.junctions.push(p)
    } else {
      const right = netAt[b]
      if (left === right) {
        return
      }
      left.devices.push(p)
      right.devices.push(p)
    }
  }
  return netAt
}

const reverseRow = (row: Step[]) =>
  [...row].reverse().map((s) => ({
    part: s.part,
    left: s.right,
    right: s.left,
    reversed: !s.reversed,
  }))

function readRows(devices: Piece[], supply: Piece, netAt: Record<string, Net>) {
  const nets = [...new Set(Object.values(netAt))]
  if (nets.some((n) => n.devices.length < 2)) {
    return
  }
  const hubs = nets.filter((n) => n.devices.length > 2)
  const visited = new Set<Piece>()
  function trace(start: Net, first: Piece, end: Net) {
    const row: Step[] = []
    let from = start,
      part = first
    while (!visited.has(part)) {
      visited.add(part)
      const a = netAt[part.id + '.a'],
        b = netAt[part.id + '.b']
      const to = from === a ? b : a
      row.push({ part, left: from, right: to, reversed: from === b })
      if (to === end) {
        return row
      }
      if (to.devices.length !== 2) {
        return
      }
      from = to
      part = to.devices[0] === part ? to.devices[1] : to.devices[0]
    }
    return undefined
  }
  const pos = netAt[supply.id + '.a'],
    neg = netAt[supply.id + '.b']
  if (hubs.length === 0) {
    visited.add(supply)
    const path = trace(pos, pos.devices[0] === supply ? pos.devices[1] : pos.devices[0], neg)
    if (!path || visited.size !== devices.length) {
      return
    }
    // Keep switches adjacent to the supply in its row, leaving the loads together.
    const first = path.findIndex((s) => s.part.kind !== 'switch')
    let last = path.findLastIndex((s) => s.part.kind !== 'switch')
    if (first < 0) {
      return
    }
    const maxTopCount = Math.ceil((path.length + 1) / 2)
    last = Math.min(last, first + maxTopCount - 1)
    return [
      path.slice(first, last + 1),
      [
        ...reverseRow(path.slice(0, first)),
        { part: supply, left: pos, right: neg, reversed: false },
        ...reverseRow(path.slice(last + 1)),
      ],
    ]
  }
  if (hubs.length !== 2 || hubs[0].devices.length !== hubs[1].devices.length) {
    return
  }
  const branches: Step[][] = []
  let supplyRow: Step[] | undefined
  for (const part of hubs[0].devices) {
    const row = trace(hubs[0], part, hubs[1])
    if (!row) {
      return
    }
    if (row.some((s) => s.part === supply)) {
      supplyRow = row
    } else {
      branches.push(row)
    }
  }
  if (!supplyRow || visited.size !== devices.length) {
    return
  }
  const rowAnchor = (row: Step[]) => row.find((s) => s.part.kind === 'lamp')?.part ?? row[0].part
  branches.sort((a, b) => {
    const p = rowAnchor(a),
      q = rowAnchor(b)
    return p.y - q.y || p.id.localeCompare(q.id, 'en', { numeric: true })
  })
  const rows = [...branches, supplyRow]
  return supplyRow.some((s) => s.part === supply && s.reversed) ? rows.map(reverseRow) : rows
}

function findShuntVoltmeters(devices: Piece[], netAt: Record<string, Net>): ShuntVoltmeter[] {
  const paired: ShuntVoltmeter[] = []
  const usedTargets = new Set<string>()
  for (const v of devices) {
    if (v.kind !== 'voltmeter') {
      continue
    }
    const va = netAt[v.id + '.a']
    const vb = netAt[v.id + '.b']
    const candidates = devices.filter((d) => {
      if (isSupply(d) || d.kind === 'switch' || d.kind === 'voltmeter') {
        return false
      }
      const da = netAt[d.id + '.a']
      const db = netAt[d.id + '.b']
      return (da === va && db === vb) || (da === vb && db === va)
    })
    if (candidates.length === 1 && !usedTargets.has(candidates[0].id)) {
      usedTargets.add(candidates[0].id)
      paired.push({ meter: v, target: candidates[0] })
    }
  }
  return paired
}

function stripShunts(
  devices: Piece[],
  netAt: Record<string, Net>,
  shunts: ShuntVoltmeter[]
): { coreDevices: Piece[]; coreNetAt: Record<string, Net> } {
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
    const partId = pin.slice(0, pin.indexOf('.'))
    if (shunts.some((s) => s.meter.id === partId)) {
      continue
    }
    const mapped = cloned.get(net)
    if (mapped) {
      coreNetAt[pin] = mapped
    }
  }
  return { coreDevices, coreNetAt }
}

/** Arrange a new two-terminal series/parallel drawing without changing its electrical nets. */
export function layoutTextbookCircuit(graph: CircuitGraph): CircuitGraph {
  if (graph.changes || graph.focus || graph.explanation) {
    return graph
  }
  const devices = graph.parts.filter((p) => p.kind !== 'junction')
  const supplies = devices.filter(isSupply)
  if (
    supplies.length !== 1 ||
    devices.length < 2 ||
    devices.some((p) => terminals(p).length !== 2)
  ) {
    return graph
  }
  const netAt = readNets(graph)
  if (!netAt) {
    return graph
  }
  let shuntVoltmeters = findShuntVoltmeters(devices, netAt)
  let rows: Step[][] | undefined
  if (shuntVoltmeters.length > 0) {
    const { coreDevices, coreNetAt } = stripShunts(devices, netAt, shuntVoltmeters)
    rows = readRows(coreDevices, supplies[0], coreNetAt)
    if (!rows) {
      shuntVoltmeters = []
    }
  }
  if (!rows) {
    rows = readRows(devices, supplies[0], netAt)
  }
  if (!rows) {
    return graph
  }

  const columns = Math.max(...rows.map((r) => r.length))
  const spacing = columns >= 3 ? 126 : 160
  const railSpan = Math.max(RIGHT_RAIL - LEFT_RAIL, 136 + spacing * (columns - 1))
  const moved: Record<string, Piece> = Object.create(null)
  const added: Piece[] = []
  const usedIds = new Set(graph.parts.map((p) => p.id))
  const wires: Wire[] = []
  let next = 1
  function junction(x: number, y: number, existing?: Piece) {
    if (existing) {
      moved[existing.id] = { ...existing, x, y }
      return existing.id + '.a'
    }
    while (usedIds.has('J' + next)) {
      next++
    }
    const p = newPiece('junction', 'J' + next++, { x, y })
    usedIds.add(p.id)
    added.push(p)
    return p.id + '.a'
  }
  const shuntedIds = new Set(shuntVoltmeters.map((s) => s.target.id))
  const shuntedRows = new Set<number>()
  rows.forEach((row, r) => {
    if (row.some((step) => shuntedIds.has(step.part.id))) {
      shuntedRows.add(r)
    }
  })
  const rowHeights: number[] = []
  for (let r = 0; r < rows.length; r++) {
    if (r === 0) {
      rowHeights.push(rowY(0) + (shuntedRows.has(0) ? 40 : 0))
    } else {
      const gap = rows.length === 2 && columns >= 3 ? Math.min(260, columns * 54) : 98
      rowHeights.push(rowHeights[r - 1] + gap + (shuntedRows.has(r) ? 75 : 0))
    }
  }
  function rail(net: Net, x: number) {
    const original = [...net.junctions].sort((a, b) => a.y - b.y || a.x - b.x)
    const heights = [...rowHeights]
    const extra = Math.max(0, original.length - heights.length)
    // Reuse extra pre-existing junctions along the rail, leaving every row a distinct tap.
    for (let gap = 0; gap < rowHeights.length - 1; gap++) {
      const count = Math.floor((extra + gap) / (rowHeights.length - 1))
      for (let k = 1; k <= count; k++) {
        heights.push(
          rowHeights[gap] + Math.round(((rowHeights[gap + 1] - rowHeights[gap]) * k) / (count + 1))
        )
      }
    }
    heights.sort((a, b) => a - b)
    const at: Record<number, string> = {}
    let previous: string | undefined
    for (const [i, y] of heights.entries()) {
      const pin = junction(x, y, original[i])
      if (previous) {
        wires.push([previous, pin])
      }
      at[y] = pin
      previous = pin
    }
    return at
  }
  const left = rail(rows[0][0].left, LEFT_RAIL)
  const right = rail(rows[0][rows[0].length - 1].right, LEFT_RAIL + railSpan)
  rows.forEach((row, r) => {
    const y = rowHeights[r]
    // Align first loads across branches. Center the supply row independently.
    const slots = r === rows.length - 1 ? row.length : columns
    const firstX = LEFT_RAIL + (railSpan - spacing * (slots - 1)) / 2
    let previous = left[y]
    row.forEach(({ part, left: net, reversed }, column) => {
      const x = firstX + spacing * column
      if (column > 0) {
        const between = [...net.junctions].sort((a, b) => a.x - b.x)
        for (const [i, p] of between.entries()) {
          const offset = Math.round(((spacing - 2 * PIN) * (i + 1)) / (between.length + 1))
          const pin = junction(x - spacing + PIN + offset, y, p)
          wires.push([previous, pin])
          previous = pin
        }
      }
      moved[part.id] = { ...part, x, y, rotation: undefined, flipped: reversed || undefined }
      wires.push([previous, part.id + (reversed ? '.b' : '.a')])
      previous = part.id + (reversed ? '.a' : '.b')
    })
    wires.push([previous, right[y]])
  })
  for (const { meter, target } of shuntVoltmeters) {
    const placedTarget = moved[target.id]
    if (!placedTarget) {
      return graph
    }
    const targetLeftNet = netAt[target.id + (placedTarget.flipped ? '.b' : '.a')]
    const vFlipped = netAt[meter.id + '.a'] !== targetLeftNet
    moved[meter.id] = {
      ...meter,
      x: placedTarget.x,
      y: placedTarget.y - 68,
      rotation: undefined,
      flipped: vFlipped || undefined,
    }
    const targetLeftPin = target.id + (placedTarget.flipped ? '.b' : '.a')
    const targetRightPin = target.id + (placedTarget.flipped ? '.a' : '.b')
    const vLeftPin = meter.id + (vFlipped ? '.b' : '.a')
    const vRightPin = meter.id + (vFlipped ? '.a' : '.b')
    wires.push([vLeftPin, targetLeftPin], [vRightPin, targetRightPin])
  }
  if (graph.parts.length + added.length > 80 || wires.length > 180) {
    return graph
  }
  if (
    added.length === 0 &&
    graph.parts.every((p) => {
      const placed = moved[p.id]
      return (
        placed.x === p.x &&
        placed.y === p.y &&
        placed.rotation === p.rotation &&
        Boolean(placed.flipped) === Boolean(p.flipped)
      )
    }) &&
    graph.wires.length === wires.length &&
    wires.every(([a, b], i) => graph.wires[i][0] === a && graph.wires[i][1] === b)
  ) {
    return graph
  }
  return {
    ...graph,
    parts: [...graph.parts.map((p) => moved[p.id]), ...added],
    wires,
    ...(graph.currentLabels ? { currentLabels: labelsOnWires(graph.currentLabels, wires) } : {}),
  }
}

function pinAtSide(p: Piece, side: 'left' | 'right') {
  if (side === 'left') {
    return p.id + (p.flipped ? '.b' : '.a')
  }
  return p.id + (p.flipped ? '.a' : '.b')
}

function buildWireComponents(graph: CircuitGraph) {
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
  const compAt = new Map<string, number>()
  let comp = 0
  for (const pin of neighbors.keys()) {
    if (compAt.has(pin)) {
      continue
    }
    const queue = [pin]
    compAt.set(pin, comp)
    for (const cur of queue) {
      for (const next of neighbors.get(cur) ?? []) {
        if (!compAt.has(next)) {
          compAt.set(next, comp)
          queue.push(next)
        }
      }
    }
    comp++
  }
  return compAt
}

/** Compact oversized vertical gaps and untangle flipped/narrow horizontal pairs on fallback layouts. */
export function compactCircuitLayout(graph: CircuitGraph): CircuitGraph {
  if (graph.changes || graph.focus || graph.explanation || graph.parts.length < 2) {
    return graph
  }
  const nextParts = graph.parts.map((p) => ({ ...p }))

  // Step A: Compress oversized vertical gaps while preserving intra-band relative y offsets.
  const sortedByY = [...nextParts].sort((a, b) => a.y - b.y || a.x - b.x)
  const bands: { anchorY: number; maxY: number; items: Piece[] }[] = []
  for (const p of sortedByY) {
    const last = bands.at(-1)
    if (last && p.y - last.maxY <= 24) {
      last.items.push(p)
      last.maxY = Math.max(last.maxY, p.y)
    } else {
      bands.push({ anchorY: p.y, maxY: p.y, items: [p] })
    }
  }
  const needsCompactY =
    bands[0].anchorY > 140 ||
    bands.some((b, i) => i > 0 && b.anchorY - bands[i - 1].anchorY > 145)
  if (needsCompactY) {
    let targetAnchor = Math.min(bands[0].anchorY, 90)
    for (let i = 0; i < bands.length; i++) {
      if (i > 0) {
        const rawGap = bands[i].anchorY - bands[i - 1].anchorY
        targetAnchor += Math.min(rawGap, 105)
      }
      const delta = targetAnchor - bands[i].anchorY
      if (delta !== 0) {
        for (const p of bands[i].items) {
          p.y += delta
        }
      }
    }
  }

  // Step B: Untangle adjacent horizontal two-terminal pairs and widen narrow 2-device rows.
  const compAt = buildWireComponents(graph)
  const directWires = new Set(graph.wires.map(([a, b]) => pairKey(a, b)))
  const sameNet = (u: string, v: string) => compAt.has(u) && compAt.get(u) === compAt.get(v)

  const devices = nextParts.filter((p) => p.kind !== 'junction').sort((a, b) => a.y - b.y || a.x - b.x)
  const rows: { anchorY: number; items: Piece[] }[] = []
  for (const p of devices) {
    const row = rows.find((r) => Math.abs(p.y - r.anchorY) <= 16)
    if (row) {
      row.items.push(p)
    } else {
      rows.push({ anchorY: p.y, items: [p] })
    }
  }
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x)
    for (let i = 0; i + 1 < row.items.length; i++) {
      const left = row.items[i]
      const right = row.items[i + 1]
      if (
        left.rotation ||
        right.rotation ||
        terminals(left).length !== 2 ||
        terminals(right).length !== 2
      ) {
        continue
      }
      const hasBetween = devices.some(
        (other) =>
          other !== left &&
          other !== right &&
          Math.abs(other.y - left.y) <= 28 &&
          other.x > left.x &&
          other.x < right.x
      )
      if (hasBetween) {
        continue
      }
      const lOuter = pinAtSide(left, 'left')
      const lInner = pinAtSide(left, 'right')
      const rInner = pinAtSide(right, 'left')
      const rOuter = pinAtSide(right, 'right')
      if (directWires.has(pairKey(lOuter, rOuter)) && !sameNet(lInner, rInner)) {
        const tmpX = left.x
        left.x = right.x
        right.x = tmpX
        row.items[i] = right
        row.items[i + 1] = left
      } else if (directWires.has(pairKey(lOuter, rInner)) && !sameNet(lInner, rOuter)) {
        left.flipped = !left.flipped || undefined
      } else if (directWires.has(pairKey(lInner, rOuter)) && !sameNet(lOuter, rInner)) {
        right.flipped = !right.flipped || undefined
      }
    }
    if (row.items.length === 2) {
      row.items.sort((a, b) => a.x - b.x)
      const [first, second] = row.items
      if (second.x - first.x < 140) {
        const mid = Math.min(VIEW_WIDTH - 124, Math.max(124, Math.round((first.x + second.x) / 2)))
        first.x = mid - 76
        second.x = mid + 76
      }
    }
  }

  for (const p of nextParts) {
    const clamped = editablePosition(p, p.kind, p.rotation)
    p.x = clamped.x
    p.y = clamped.y
  }

  // Step C: If residual wire crossings remain, try flipping horizontal parts or swapping adjacent peers.
  if (graph.wires.length > 0 && graph.wires.length <= 36) {
    const routeMetrics = (candidate: Piece[]) => {
      const h = Math.max(360, ...candidate.map((p) => p.y + 70))
      const w = Math.max(VIEW_WIDTH, ...candidate.map((p) => p.x + 60))
      const routed = routeCircuit(candidate, graph.wires, h, w)
      const crossings = routed.routes.filter((r) => r.full !== r.visible).length
      const length = routed.routes.reduce(
        (sum, r) =>
          sum +
          r.points
            .slice(1)
            .reduce(
              (acc, pt, idx) =>
                acc + Math.abs(pt.x - r.points[idx].x) + Math.abs(pt.y - r.points[idx].y),
              0
            ),
        0
      )
      return { crowded: routed.crowded, crossings, length }
    }
    let bestScore = routeMetrics(nextParts)
    if (bestScore.crossings > 0 || bestScore.crowded) {
      const isBetter = (
        next: { crowded: boolean; crossings: number; length: number },
        cur: { crowded: boolean; crossings: number; length: number }
      ) =>
        (next.crossings < cur.crossings && (!next.crowded || cur.crowded)) ||
        (next.crossings === cur.crossings && !next.crowded && cur.crowded)
      for (const p of nextParts) {
        if (p.kind === 'junction' || p.rotation || isSupply(p)) {
          continue
        }
        const origFlipped = p.flipped
        p.flipped = !origFlipped || undefined
        const score = routeMetrics(nextParts)
        if (isBetter(score, bestScore)) {
          bestScore = score
        } else {
          p.flipped = origFlipped
        }
      }
      if (bestScore.crossings > 0 || bestScore.crowded) {
        for (const row of rows) {
          for (let i = 0; i + 1 < row.items.length; i++) {
            const left = row.items[i]
            const right = row.items[i + 1]
            if (left.rotation || right.rotation) {
              continue
            }
            const tmpX = left.x
            left.x = right.x
            right.x = tmpX
            const score = routeMetrics(nextParts)
            if (isBetter(score, bestScore)) {
              bestScore = score
              row.items[i] = right
              row.items[i + 1] = left
            } else {
              right.x = left.x
              left.x = tmpX
            }
          }
        }
      }
    }
  }

  const unchanged = graph.parts.every((orig, i) => {
    const cur = nextParts[i]
    return (
      cur.x === orig.x &&
      cur.y === orig.y &&
      cur.rotation === orig.rotation &&
      Boolean(cur.flipped) === Boolean(orig.flipped)
    )
  })
  return unchanged ? graph : { ...graph, parts: nextParts }
}
