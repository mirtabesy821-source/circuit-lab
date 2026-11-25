import { LEFT_RAIL, PIN, RIGHT_RAIL, rowY } from './board.js'
import {
  isSupply,
  labelsOnWires,
  newPiece,
  terminals,
  type CircuitGraph,
  type Piece,
  type Wire,
} from './editorGraph.js'

type Net = { devices: Piece[]; junctions: Piece[] }
type Step = { part: Piece; left: Net; right: Net; reversed: boolean }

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
    let degreeSum = 0
    for (const member of queue) {
      const adjacent = neighbors[member]
      degreeSum += adjacent.length
      for (const other of adjacent) {
        if (!netAt[other]) {
          queue.push(other)
          netAt[other] = net
        }
      }
    }
    // A redundant loop of wire can itself be the subject of a fault question.
    if (degreeSum / 2 !== queue.length - 1) {
      return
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
    const last = path.findLastIndex((s) => s.part.kind !== 'switch')
    if (first < 0) {
      return
    }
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
  const rows = netAt && readRows(devices, supplies[0], netAt)
  if (!rows) {
    return graph
  }

  const columns = Math.max(...rows.map((r) => r.length))
  const spacing = 160
  const railSpan = Math.max(RIGHT_RAIL - LEFT_RAIL, 200 + spacing * (columns - 1))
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
  const rowHeights = rows.map((_, i) => rowY(i))
  function rail(net: Net, x: number) {
    const original = [...net.junctions].sort((a, b) => a.y - b.y || a.x - b.x)
    const heights = [...rowHeights]
    const extra = Math.max(0, original.length - heights.length)
    // Reuse extra pre-existing junctions along the rail, leaving every row a distinct tap.
    for (let gap = 0; gap < rowHeights.length - 1; gap++) {
      const count = Math.floor((extra + gap) / (rowHeights.length - 1))
      for (let k = 1; k <= count; k++) {
        heights.push(rowY(gap) + Math.round(((rowY(gap + 1) - rowY(gap)) * k) / (count + 1)))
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
    const y = rowY(r)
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
