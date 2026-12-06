import type { Point } from './board.js'
import { moveWiredPart, terminals, type Piece, type Wire } from './editorGraph.js'
import { portsFor } from './teachingParts.js'
import { routeCircuit } from './wireRoute.js'

type Chain = { ends: Wire; corners: string[] }
type Pin = Point & { part: Piece; offset: Point; neighbors: string[] }
type Routing = ReturnType<typeof routeCircuit>
const distance = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)

function routeCost({
  routes,
  crowded,
}: Pick<ReturnType<typeof routeCircuit>, 'routes' | 'crowded'>) {
  let cost = crowded ? 1e6 : 0
  for (const route of routes) {
    if (
      route.points.length < 2 ||
      distance(route.points[0], route.points[route.points.length - 1]) === 0
    ) {
      cost += 1e6
    }
    if (route.full !== route.visible) {
      cost += 2e4 * (route.visible.split(' M').length - 1)
    }
    cost += 32 * (route.points.length - 2)
    route.points.slice(1).forEach((p, i) => {
      cost += distance(p, route.points[i])
    })
  }
  return cost
}

// A series of two-way junctions carries one conductor. Route it as a whole, then
// put its editable junctions back on the new line in their original order.
function splitChain(points: Point[], count: number): Point[] {
  if (
    points.length === count + 2 &&
    points.slice(1).every((p, i) => distance(p, points[i]) >= 10)
  ) {
    return points.slice(1, -1)
  }
  const lengths = points.slice(1).map((p, i) => distance(p, points[i]))
  const total = lengths.reduce((a, b) => a + b, 0)
  if (total < 10 * (count + 1)) {
    return []
  }
  return Array.from({ length: count }, (_, i) => {
    let offset = (total * (i + 1)) / (count + 1)
    let j = 0
    while (j < lengths.length - 1 && offset > lengths[j]) {
      offset -= lengths[j++]
    }
    const a = points[j],
      b = points[j + 1]
    return {
      x: Math.round(a.x + Math.sign(b.x - a.x) * offset),
      y: Math.round(a.y + Math.sign(b.y - a.y) * offset),
    }
  })
}

function connectedPins(parts: Piece[], wires: Wire[]) {
  const pins: Record<string, Pin> = Object.create(null)
  for (const part of parts) {
    const ports = portsFor(part.kind, part.rotation, part.flipped)
    terminals(part).forEach((id, i) => {
      const offset = ports[i]
      pins[id] = { part, offset, x: part.x + offset.x, y: part.y + offset.y, neighbors: [] }
    })
  }
  for (const [a, b] of wires) {
    pins[a].neighbors.push(b)
    pins[b].neighbors.push(a)
  }
  return pins
}

function branchEnds(id: string, pins: Record<string, Pin>) {
  return pins[id].neighbors.map((next) => {
    let from = id
    let end = next
    // Follow the wire through its saved elbows to the next terminal or branch.
    while (pins[end].part.kind === 'junction' && pins[end].neighbors.length === 2) {
      const [a, b] = pins[end].neighbors
      const following = a === from ? b : a
      from = end
      end = following
    }
    return pins[end]
  })
}

function branchPositions(pin: Pin, anchors: Pin[], moved: Piece, height: number, width: number) {
  const choices: Point[] = []
  for (const anchor of anchors) {
    const part = anchor.part.id === moved.id ? moved : anchor.part
    const { x: dx, y: dy } = anchor.offset
    const terminal = { x: part.x + dx, y: part.y + dy }
    const axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
    const direction = Math.sign(anchor.offset[axis])
    // Keep the existing rail if the terminal still faces it, or move the tap
    // just outside the pin when the device has been dragged across that rail.
    if ((pin[axis] - terminal[axis]) * direction >= 10) {
      choices.push({ ...terminal, [axis]: pin[axis] })
    }
    const previousReach = (pin[axis] - anchor[axis]) * direction
    const portReach = Math.abs(anchor.offset[axis])
    const reach = previousReach >= 10 ? Math.min(previousReach, portReach) : portReach
    choices.push({ ...terminal, [axis]: terminal[axis] + direction * reach })
  }
  if (anchors.length >= 3) {
    // The coordinate medians minimize the total orthogonal length of a star.
    // Also try a partial slide in case a device occupies that intersection.
    const median = (axis: 'x' | 'y') => {
      const values = anchors
        .map((p) => p.part.id === moved.id ? moved[axis] + p.offset[axis] : p[axis])
        .sort((a, b) => a - b)
      const middle = (values.length - 1) / 2
      return Math.round((values[Math.floor(middle)] + values[Math.ceil(middle)]) / 2)
    }
    const center = { x: median('x'), y: median('y') }
    choices.push(center, { x: Math.round((center.x + pin.x) / 2), y: Math.round((center.y + pin.y) / 2) })
  }
  return choices.filter((p, i) => p.x >= 3 && p.x <= width - 3 && p.y >= 3 && p.y <= height - 3 &&
    choices.findIndex((q) => p.x === q.x && p.y === q.y) === i)
}

function collectChains(
  pins: Record<string, Pin>,
  flexible: Set<string>,
  mobile: Set<string>
): Chain[] {
  const chains: Chain[] = []
  const seen = new Set<string>()
  for (const [start, pin] of Object.entries(pins)) {
    if (flexible.has(start)) {
      continue
    }
    for (const next of pin.neighbors) {
      if (seen.has(start + '|' + next)) {
        continue
      }
      let from = start,
        to = next
      const corners: string[] = []
      while (flexible.has(to)) {
        corners.push(pins[to].part.id)
        const [a, b] = pins[to].neighbors
        const following = a === from ? b : a
        from = to
        to = following
      }
      seen.add(to + '|' + from)
      if (start !== to && (mobile.has(start) || mobile.has(to))) {
        chains.push({ ends: [start, to], corners })
      } else {
        const original = [start, ...corners.map((id) => id + '.a'), to]
        original
          .slice(1)
          .forEach((end, i) => chains.push({ ends: [original[i], end], corners: [] }))
      }
    }
  }
  return chains
}

export function layoutWireDrag(
  parts: Piece[],
  wires: Wire[],
  moved: Piece,
  height: number,
  width: number,
  { preview = false, previous }: { preview?: boolean; previous?: Routing } = {}
): Piece[] {
  const original = parts.find((p) => p.id === moved.id)
  if (original && moved.x === original.x && moved.y === original.y) {
    return parts
  }
  const basic = moveWiredPart(parts, wires, moved)
  if (moved.kind === 'junction') {
    return basic
  }
  const pins = connectedPins(parts, wires)
  const affected = new Set(terminals(moved))
  for (const id of affected) {
    for (const next of pins[id].neighbors) {
      if (pins[next].part.kind === 'junction') {
        affected.add(next)
      }
    }
  }
  const flexible = new Set<string>()
  const repair =
    !preview &&
    previous &&
    wires.some(([a, b], i) => {
      const r = previous.routes[i]
      return (
        (affected.has(a) || affected.has(b)) &&
        (r.visible !== r.full || (previous.crowded && r.points.length > 2))
      )
    })
  const taps: { part: Piece; choices: Point[] }[] = []
  const aligned = new Map<string, Point>()
  const rails = new Map<string, Point>()
  for (const id of affected) {
    const pin = pins[id]
    if (pin.part.kind !== 'junction') {
      continue
    }
    if (pin.neighbors.length === 2) {
      flexible.add(id)
      continue
    }
    // A planar junction has up to four wire directions. High-fanout terminal
    // blocks serve many stationary loads and stay in place during a single drag.
    if (pin.neighbors.length < 3 || pin.neighbors.length > 4) {
      continue
    }
    const ends = branchEnds(id, pins)
    // On a shared rail, follow its directly attached device and keep the other
    // rail taps independent. An isolated branch serves all its terminal leads.
    const rail = ends.some((p) => p.part.kind === 'junction')
    const anchors = rail ? pin.neighbors.map((k) => pins[k]).filter((p) => p.part.kind !== 'junction') : ends
    if (!anchors.length || (!repair && !anchors.some((p) => p.part.id === moved.id))) {
      continue
    }
    const choices = branchPositions(pin, anchors, moved, height, width)
    if (!rail) {
      const following = branchPositions(pin, anchors.filter((p) => p.part.id === moved.id), moved, height, width)
      if (following.length) {
        aligned.set(pin.part.id, following[0])
      }
    }
    if (anchors.length === 1 && choices.length) {
      // When untangling saved wiring, keep the rails of stationary devices
      // anchored and let the intervening wire corners find a new route.
      rails.set(pin.part.id, anchors[0].part.id === moved.id ? choices[0] : pin.part)
    } else {
      taps.push({ part: pin.part, choices: choices.filter((p) => p.x !== pin.x || p.y !== pin.y) })
    }
  }
  if (
    !taps.length &&
    !rails.size &&
    ![...flexible].some((k) => pins[k].neighbors.some((n) => flexible.has(n)))
  ) {
    return basic
  }
  const fast = { fast: true, settled: previous?.routes }
  const basicRoutes = routeCircuit(basic, wires, height, width, fast)
  if (
    !basicRoutes.crowded &&
    basicRoutes.routes.every((r) => r.full === r.visible && r.points.length === 2)
  ) {
    return basic
  }

  const mobile = new Set([
    ...terminals(moved),
    ...taps.map((t) => t.part.id + '.a'),
    ...[...rails.keys()].map((id) => id + '.a'),
  ])
  const chains = collectChains(pins, flexible, mobile)
  const rerouted = new Set(chains.flatMap((chain) => chain.corners))
  const fixed = basic
    .filter((p) => !rerouted.has(p.id))
    .map((p) => (rails.has(p.id) ? { ...p, ...rails.get(p.id) } : p))
  const links = chains.map((c) => c.ends)
  function sketch(layout: Piece[], quick = true) {
    const result = routeCircuit(layout, links, height, width, { fast: quick })
    return { cost: routeCost(result), ...result }
  }
  let layout = fixed,
    best = sketch(layout)
  for (const { part, choices } of taps) {
    const base = layout
    for (const point of choices) {
      const trial = base.map((p) => (p.id === part.id ? { ...p, ...point } : p))
      const candidate = sketch(trial)
      if (candidate.cost < best.cost) {
        layout = trial
        best = candidate
      }
    }
  }
  // Moving both ends of a branch together can clear a crossing that moving either
  // junction alone would keep. Refine just these two layouts on pointer release.
  let refined = false
  if (aligned.size && (best.crowded || best.routes.some((r) => r.full !== r.visible))) {
    const following = layout.map((p) => aligned.has(p.id) ? { ...p, ...aligned.get(p.id) } : p)
    if (following.some((p, i) => p.x !== layout[i].x || p.y !== layout[i].y)) {
      if (!preview) {
        best = sketch(layout, false)
        refined = true
      }
      const alternative = sketch(following, preview)
      if (alternative.cost < best.cost) {
        best = alternative
        layout = following
      }
    }
  }
  const positions: Record<string, Piece> = Object.fromEntries(layout.map((p) => [p.id, p]))
  const stretched = { ...positions }
  const resolved = preview || !rerouted.size || refined ? best : routeCircuit(layout, links, height, width)
  for (const [i, chain] of chains.entries()) {
    if (!chain.corners.length) {
      continue
    }
    const points = splitChain(resolved.routes[i].points, chain.corners.length)
    chain.corners.forEach((id, j) => {
      const corner = pins[id + '.a'].part
      positions[id] = points.length ? { ...corner, ...points[j] } : corner
      stretched[id] = corner
    })
    const sequence = [chain.ends[0], ...chain.corners.map((id) => id + '.a'), chain.ends[1]]
    for (const order of [sequence, [...sequence].reverse()]) {
      const end = pins[order[0]],
        after = positions[end.part.id]
      for (const axis of ['x', 'y'] as const) {
        if (after[axis] === end.part[axis]) {
          continue
        }
        for (const pin of order.slice(1, -1)) {
          const corner = pins[pin].part
          if (corner[axis] !== end[axis]) {
            break
          }
          stretched[corner.id] = { ...stretched[corner.id], [axis]: after[axis] + end.offset[axis] }
        }
      }
    }
  }
  const retained = basic.map((p) => stretched[p.id] ?? p)
  const relaxed = basic.map((p) => positions[p.id] ?? p)
  function cost(candidate: Piece[]) {
    return routeCost(routeCircuit(candidate, wires, height, width, preview ? fast : undefined))
  }
  let result = retained,
    score = cost(retained)
  if (!relaxed.every((p, i) => p.x === retained[i].x && p.y === retained[i].y)) {
    const relaxedCost = cost(relaxed)
    if (relaxedCost < score) {
      result = relaxed
      score = relaxedCost
    }
  }
  const basicCost = !preview && aligned.size ? cost(basic) : routeCost(basicRoutes)
  return basicCost <= score ? basic : result
}
