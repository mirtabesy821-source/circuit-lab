import { LEFT_RAIL, RIGHT_RAIL, VIEW_WIDTH, rowY } from './board.js'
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

function buildSeriesZigzag(
  original: CircuitGraph,
  loop: Step[],
  supply: Piece,
  shunts: ShuntVoltmeter[],
  netAt: Record<string, Net>
): CircuitGraph | undefined {
  if (loop.length < 2) {
    return undefined
  }
  const firstHalf = Math.ceil(loop.length / 2)
  const row0 = loop.slice(0, firstHalf)
  const row1 = loop.slice(firstHalf)
  const row2: Step[] = [
    { part: supply, left: netAt[supply.id + '.b'], right: netAt[supply.id + '.a'], reversed: true },
  ]
  const y0 = 78,
    y1 = 178,
    y2 = 278
  const parts: Piece[] = []
  const wires: Wire[] = []
  let nextJ = 1
  const addJ = (x: number, y: number) => {
    const p = newPiece('junction', 'JZ' + nextJ++, { x, y })
    parts.push(p)
    return p.id + '.a'
  }
  const placeRow = (steps: Step[], y: number, dir: 'right' | 'left') => {
    const xs =
      steps.length === 1
        ? [230]
        : steps.length === 2
          ? [148, 312]
          : steps.map((_, i) => 110 + i * 120)
    const ordered = dir === 'right' ? steps : [...steps].reverse()
    const pins: string[] = []
    ordered.forEach((step, idx) => {
      const x = xs[idx]
      const flipped = dir === 'right' ? step.reversed || undefined : !step.reversed || undefined
      parts.push({ ...step.part, x, y, rotation: undefined, flipped })
    })
    for (const step of steps) {
      pins.push(step.part.id + (step.reversed ? '.b' : '.a'))
      pins.push(step.part.id + (step.reversed ? '.a' : '.b'))
    }
    return pins
  }
  const r0 = placeRow(row0, y0, 'right')
  const r1 = placeRow(row1, y1, 'left')
  const r2 = placeRow(row2, y2, 'right')
  // Snake path: leftTop -> row0 -> rightMid -> row1 (right to left) -> leftMid -> row2 -> rightBot -> ...
  // Wait: row2 carries supply going left->right, so its exit is rightBot, looping back along right outer rail to leftTop?
  // Cleaner snake without crossings: supply in row2 goes right-to-left!
  // Let's trace: (46, y0) -> row0 -> (414, y0) -> (414, y1) -> row1 (right->left) -> (46, y1) -> (46, y2) -> row2 (left->right) -> return up? No, return up would cross!
  // If row2 goes right-to-left? No, 3 rows snake connects top-left to bottom-right unless even number of rows.
  // Use 2-level S-turn if we put supply on row1 left->right and loads split top + side, OR 4-corner snake:
  // Actually: top row0 (left->right), right edge goes DOWN to row1 (right->left), row1 exits at left to row2 (left->right), and row2 exits on right... wait!
  // If row0 is left->right, row1 is right->left, then left->left connects top-left to mid-left (Wait: row0 entry is top-left, row1 exit is mid-left! Wait: top-left -> row0 -> top-right -> mid-right -> row1 -> mid-left -> bottom-left -> row2 -> bottom-right -> wait: bottom-right to top-left crosses!)
  // Instead: bottom-left -> row2 (left->right) -> bottom-right? No, if top-left connects to mid-left on the left rail, wait:
  // With 3 rows and ONLY 1 loop, (left-top -> row0 -> right-top -> right-mid -> row1 -> left-mid) already closes if row2 is between left-mid and left-top! No, row2 is at bottom:
  // Put supply at row1 (middle, right->left):
  // Top-left (46, y0) -> row0 (left->right) -> (414, y0) -> (414, y1) -> row1 (right->left) -> (414? no, exits at 46, y1) -> (46, y2) -> row2 (left->right) -> (414, y2)? Still top-left vs bottom-right.
  // Why? Because any 2-row or 4-row cycle returns cleanly on outer rails without crossing!
  // A 3-row staircase without crossings puts a component on the outer left rail or uses right-side drop:
  // Top-left (46, y0) -> row0 (left->right) -> (395, y0) -> (395, y1) -> row1 (right->left) -> (90, y1) -> (90, y2) -> row2 (left->right) -> (430, y2) -> (430, y0-30)...
  // Even simpler and 100% standard textbook staircase: place row0 (left->right), row1 (right->left) -> left outer column -> bottom row2 (left->right) -> right outer rail going around outside!
  // Let's wire with explicit outer corners so it NEVER crosses:
  // 1. row0 left->right at y0=96, x in [115..345]
  // 2. right drop at x=416 from y0=96 to y1=186
  // 3. row1 right->left at y1=186
  // 4. left drop at x=58 from y1=186 to y2=276
  // 5. row2 left->right at y2=276
  // 6. outer return from (434, y2=276) -> (434, y0-46=50) -> (36, 50) -> (36, y0=96) -> row0 entry!
  void parts.length
  parts.length = 0
  wires.length = 0
  const r0Left = addJ(46, 96),
    r0Right = addJ(404, 96)
  const r1Right = addJ(404, 186),
    r1Left = addJ(58, 186)
  const r2Left = addJ(58, 276),
    r2Right = addJ(434, 276)
  const topRightOuter = addJ(434, 46),
    topLeftOuter = addJ(46, 46)
  const placeCleanRow = (steps: Step[], y: number, dir: 'right' | 'left', startPin: string, endPin: string) => {
    const span = steps.length === 1 ? [230] : steps.length === 2 ? [155, 305] : steps.map((_, i) => 125 + i * 105)
    const seq = dir === 'right' ? steps : [...steps].reverse()
    const items = seq.map((step, i) => ({
      step,
      x: dir === 'right' ? span[i] : span[span.length - 1 - i],
    }))
    // Always wire in electrical order (`steps`), matching coordinates assigned to `seq`.
    const posByStep = new Map(items.map((it) => [it.step, it.x]))
    let prev = startPin
    for (const step of steps) {
      const x = posByStep.get(step)
      if (x === undefined) {
        continue
      }
      const flipped = dir === 'right' ? step.reversed || undefined : !step.reversed || undefined
      parts.push({ ...step.part, x, y, rotation: undefined, flipped })
      wires.push([prev, step.part.id + (step.reversed ? '.b' : '.a')])
      prev = step.part.id + (step.reversed ? '.a' : '.b')
    }
    wires.push([prev, endPin])
  }
  placeCleanRow(row0, 96, 'right', r0Left, r0Right)
  wires.push([r0Right, r1Right])
  placeCleanRow(row1, 186, 'left', r1Right, r1Left)
  wires.push([r1Left, r2Left])
  placeCleanRow(row2, 276, 'right', r2Left, r2Right)
  wires.push([r2Right, topRightOuter], [topRightOuter, topLeftOuter], [topLeftOuter, r0Left])
  void r0
  void r1
  void r2
  return finalizeVariant(original, parts, wires, shunts, netAt)
}

function buildSideWrapBranch(
  original: CircuitGraph,
  branches: Step[][],
  supplyRow: Step[],
  shunts: ShuntVoltmeter[],
  netAt: Record<string, Net>
): CircuitGraph | undefined {
  // Put the first 1-element branch vertically on the right outer rail, creating an asymmetric wraparound look.
  const singleIdx = branches.findIndex((b) => b.length === 1)
  if (singleIdx < 0 || branches.length < 2) {
    return undefined
  }
  const wrapStep = branches[singleIdx][0]
  const innerBranches = branches.filter((_, i) => i !== singleIdx)
  const innerRows = [...innerBranches, supplyRow]
  const columns = Math.max(...innerRows.map((r) => r.length))
  const spacing = 148
  const leftX = 36
  const midRightX = Math.max(330, leftX + 180 + spacing * (columns - 1))
  const outerRightX = midRightX + 76
  const rowHeights = innerRows.map((_, r) => 78 + r * 98)
  const botY = rowHeights[rowHeights.length - 1]
  const parts: Piece[] = []
  const wires: Wire[] = []
  let nextJ = 1
  const addJ = (x: number, y: number) => {
    const p = newPiece('junction', 'JW' + nextJ++, { x, y })
    parts.push(p)
    return p.id + '.a'
  }
  const leftPins = rowHeights.map((y) => addJ(leftX, y))
  const midRightPins = rowHeights.map((y) => addJ(midRightX, y))
  for (let r = 1; r < rowHeights.length; r++) {
    wires.push([leftPins[r - 1], leftPins[r]], [midRightPins[r - 1], midRightPins[r]])
  }
  innerRows.forEach((row, r) => {
    const y = rowHeights[r]
    const slots = row.length === columns ? columns : row.length
    const firstX = leftX + (midRightX - leftX - spacing * (slots - 1)) / 2
    let prev = leftPins[r]
    row.forEach(({ part, reversed }, col) => {
      const x = firstX + spacing * col
      parts.push({ ...part, x, y, rotation: undefined, flipped: reversed || undefined })
      wires.push([prev, part.id + (reversed ? '.b' : '.a')])
      prev = part.id + (reversed ? '.a' : '.b')
    })
    wires.push([prev, midRightPins[r]])
  })
  // Wrap branch goes from left top (via top rail above y=78) or right side?
  // Note leftPins[0] is common left bus, midRightPins[0] is common right bus!
  // Connect top-left (leftPins[0]) -> outerTopLeft -> outerTopRight -> wrapStep (vertical down) -> outerBotRight -> midRightPins[last]!
  //Wait: leftPins[0] is already connected to leftPins[last]. Going above row 0 from leftPins[0] to (outerRightX, 34) down through wrapStep to (outerRightX, botY) -> midRightPins[last] never crosses any wire!
  const outerTopL = addJ(leftX, 34)
  const outerTopR = addJ(outerRightX, 34)
  const outerBotR = addJ(outerRightX, botY)
  const wrapY = Math.round((34 + botY) / 2)
  parts.push({
    ...wrapStep.part,
    x: outerRightX,
    y: wrapY,
    rotation: 270,
    flipped: !wrapStep.reversed || undefined,
  })
  const wEntry = wrapStep.part.id + (wrapStep.reversed ? '.b' : '.a')
  const wExit = wrapStep.part.id + (wrapStep.reversed ? '.a' : '.b')
  wires.push(
    [leftPins[0], outerTopL],
    [outerTopL, outerTopR],
    [outerTopR, wEntry],
    [wExit, outerBotR],
    [outerBotR, midRightPins[midRightPins.length - 1]]
  )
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

function flipVertical(graph: CircuitGraph): CircuitGraph | undefined {
  if (
    graph.parts.some(
      (p) =>
        p.rotation === 270 ||
        ['rheostat', 'changeover', 'relay', 'transformer'].includes(p.kind)
    )
  ) {
    return undefined
  }
  const ys = graph.parts.map((p) => p.y)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  if (maxY - minY < 40) {
    return undefined
  }
  const parts = graph.parts.map((p) => ({
    ...p,
    y: Math.round(minY + maxY - p.y),
  }))
  return { ...graph, parts }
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
  return !routed.crowded && routed.routes.every((r) => r.full === r.visible)
}

/** Generate validated, crossing-free equivalent schematic drawing variants for student practice. */
export function generateSchematicVariants(graph: CircuitGraph): SchematicVariant[] {
  const variants: SchematicVariant[] = [
    {
      id: 'standard',
      label: '标准画法',
      description: '当前电路图标准画法',
      graph,
    },
  ]
  if (graph.parts.filter((p) => p.kind !== 'junction').length < 2 || graph.wires.length < 2) {
    return variants
  }
  const seen = new Set<string>([visualSignature(graph)])
  const pushIfValid = (id: string, label: string, description: string, candidate?: CircuitGraph) => {
    if (!acceptVariant(candidate, graph)) {
      return
    }
    const sig = visualSignature(candidate)
    if (seen.has(sig)) {
      return
    }
    seen.add(sig)
    variants.push({ id, label, description, graph: candidate })
  }

  const parsed = analyzeSeriesParallel(graph)
  if (parsed) {
    if (parsed.kind === 'series') {
      pushIfValid(
        'perimeter_loop',
        '四边环绕画法',
        '将串联元件分布到矩形四条边上（含竖向摆放），锻炼顺流追踪能力。',
        buildSeriesPerimeter(graph, parsed.loop, parsed.supply, parsed.shunts, parsed.netAt)
      )
      pushIfValid(
        'zigzag_loop',
        '折返阶梯画法',
        '用三层折返走向画出同一串联回路，避免把多层错看成并联。',
        buildSeriesZigzag(graph, parsed.loop, parsed.supply, parsed.shunts, parsed.netAt)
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
          '电源置顶反转',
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
        '电源置顶反转',
        '电源干路移至最上方并水平镜像反转支路次序。',
        buildRowLayout(
          graph,
          [supplyRow, ...[...branches].reverse()],
          parsed.shunts,
          parsed.netAt,
          true
        )
      )
      pushIfValid(
        'side_wrap_branch',
        '侧边折角画法',
        '将一条支路绕行至右侧竖向摆放，打破对称排布直觉。',
        buildSideWrapBranch(graph, branches, supplyRow, parsed.shunts, parsed.netAt)
      )
    }
  }

  // Universal fallback transforms for rheostats, mixed topologies and free-drawn circuits.
  const textbook = layoutTextbookCircuit({ ...graph, changes: undefined, focus: undefined, explanation: undefined })
  if (textbook !== graph) {
    pushIfValid('textbook_clean', '规范整理画法', '按标准水平分层母线展开的等效电路图。', {
      ...graph,
      parts: textbook.parts,
      wires: textbook.wires,
    })
  } else {
    const compacted = compactCircuitLayout({
      ...graph,
      changes: undefined,
      focus: undefined,
      explanation: undefined,
    })
    if (compacted !== graph) {
      pushIfValid('compact_clean', '紧凑整理画法', '紧凑整理后的等效电路图。', compacted)
    }
  }
  pushIfValid(
    'horizontal_mirror',
    '左右镜像画法',
    '将整张电路图左右水平镜像，改变电流顺逆时针视觉方向。',
    mirrorHorizontal(graph)
  )
  pushIfValid(
    'vertical_flip',
    '上下翻折画法',
    '将电路各行上下翻折排列，锻炼从不同视角识别节点的能力。',
    flipVertical(graph)
  )

  return variants
}
