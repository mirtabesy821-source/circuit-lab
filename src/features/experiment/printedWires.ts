import type { Point } from './board.js'
import { terminals, type CircuitGraph, type Piece, type Wire } from './editorGraph.js'
import { placePrintedParts } from './paperPlacement.js'
import type { PrintedLayout } from './printedLayout.js'
import { portsFor } from './teachingParts.js'

type Vertex = Point & { adjacent: number[]; pin?: string }
type Lane = { horizontal: boolean; at: number; from: number; to: number; vertices: number[] }

/** Use only the ink paths joining the terminals of each independently confirmed electrical node. */
export function tracePrintedCircuit(graph: CircuitGraph, nets: string[][], image: PrintedLayout,
  bridges: { pin: string; netIdx: number; side: 'above' | 'below' }[] = []): CircuitGraph | undefined {
  const placement = placePrintedParts(graph.parts, image)
  if (!placement) {
    return
  }
  const { centers, project } = placement
  const tolerance = Math.max(3, Math.ceil((project(1000, 0).x - project(0, 0).x) * 0.002))
  // Ink thickness can put centers and wire runs one pixel apart on the same printed line.
  const snapAxis = (axis: 'x' | 'y') => {
    const bands: number[][] = []
    for (const n of [...centers.values()].map(p => p[axis]).sort((a, b) => a - b)) {
      const last = bands.at(-1)
      if (last && n - last[0] <= 4) {
        last.push(n)
      } else {
        bands.push([n])
      }
    }
    const values = bands.map(b => Math.round((b[0] + b[b.length - 1]) / 2))
    return (value: number) => {
      const near = values.reduce((best, n) => Math.abs(value - n) < Math.abs(value - best) ? n : best)
      return Math.abs(near - value) <= tolerance ? near : value
    }
  }
  const snapX = snapAxis('x'), snapY = snapAxis('y')
  const parts = graph.parts.map(p => {
    const center = centers.get(p.id) as Point
    return { ...p, x: snapX(center.x), y: snapY(center.y) }
  })
  const lanes: Lane[] = [
    ...image.horizontal.map(s => ({ horizontal: true, at: snapY(project(0, s.at).y), from: project(s.from, 0).x, to: project(s.to, 0).x, vertices: [] })),
    ...image.vertical.map(s => ({ horizontal: false, at: snapX(project(s.at, 0).x), from: project(0, s.from).y, to: project(0, s.to).y, vertices: [] })),
  ]
  const nodes: Vertex[] = []
  const add = (point: Point, pin?: string) => nodes.push({ ...point, pin, adjacent: [] }) - 1
  const link = (a: number, b: number) => {
    if (a !== b && !nodes[a].adjacent.includes(b)) {
      nodes[a].adjacent.push(b)
      nodes[b].adjacent.push(a)
    }
  }
  const pinNodes = new Map<string, number>()
  const netOf = new Map(nets.flatMap((net, i) => net.map(pin => [pin, i] as const)))
  const ties: [number, number][] = []
  for (const part of parts) {
    const pins = terminals(part), offsets = portsFor(part.kind, part.rotation, part.flipped)
    for (const [i, pin] of pins.entries()) {
      if (!netOf.has(pin)) {
        continue
      }
      const offset = offsets[i]
      const point = { x: part.x + offset.x, y: part.y + offset.y }
      const node = add(point, pin)
      pinNodes.set(pin, node)
      if (part.kind === 'rheostat' && i >= 2) {
        const fixed = pins.slice(0, 2).filter(p => netOf.get(p) === netOf.get(pin))
        // Follow the arrow shaft to its perpendicular return, whether it rejoins a fixed lead or a different bus.
        const horizontal = Boolean(part.rotation)
        const center = horizontal ? part.x : part.y, along = horizontal ? part.y : part.x
        const tipDistance = (line: Lane) => Math.min(Math.abs(line.from - center), Math.abs(line.to - center))
        const shafts = lanes.filter(line => line.horizontal === horizontal && Math.abs(line.at - along) <= 32 &&
          tipDistance(line) <= 24 && line.to - line.from >= 30 &&
          (line.to <= center + tolerance || line.from >= center - tolerance))
        shafts.sort((a, b) => tipDistance(a) + Math.abs(a.at - along) - tipDistance(b) - Math.abs(b.at - along))
        const shaft = shafts.find(s => {
          const outer = Math.abs(s.from - center) > Math.abs(s.to - center) ? s.from : s.to
          return lanes.some(l => l.horizontal !== horizontal && Math.abs(l.at - outer) <= tolerance &&
            s.at >= l.from - tolerance && s.at <= l.to + tolerance)
        })
        if (shaft) {
          const bend = add(horizontal ? { x: point.x, y: shaft.at } : { x: shaft.at, y: point.y })
          shaft.vertices.push(bend)
          ties.push([node, bend])
          continue
        }
        if (fixed.length !== 1) {
          continue
        }
        // The external strap stays on the slider side of the symbol and terminates at its fixed lead.
        const target = pinNodes.get(fixed[0]) as number
        const corner = part.rotation ? { x: point.x, y: nodes[target].y } : { x: nodes[target].x, y: point.y }
        if ((corner.x === point.x && corner.y === point.y) || (corner.x === nodes[target].x && corner.y === nodes[target].y)) {
          ties.push([node, target])
        } else {
          const bend = add(corner)
          ties.push([node, bend], [bend, target])
        }
        continue
      }
      const horizontal = !part.rotation
      const center = horizontal ? part.x : part.y, at = horizontal ? part.y : part.x
      const sign = Math.sign(horizontal ? offset.x : offset.y)
      const candidates = lanes.filter(line => line.horizontal === horizontal && Math.abs(line.at - at) <= tolerance &&
        (sign > 0 ? line.to > center + tolerance && line.from >= center - tolerance
          : line.from < center - tolerance && line.to <= center + tolerance))
      const score = (line: Lane) => Math.abs(line.at - at) * 3 + Math.abs((sign > 0 ? line.from : line.to) - center)
      candidates.sort((a, b) => score(a) - score(b))
      const line = candidates[0]
      if (!line || score(line) > 95) {
        continue
      }
      const along = horizontal ? point.x : point.y
      if (sign > 0) {
        line.from = along
      } else {
        line.to = along
      }
      line.vertices.push(node)
    }
  }
  // Intersections inside a symbol are body outlines or lettering, not wire junctions.
  const insideBody = (p: Point) => parts.some(part => part.rotation
    ? Math.abs(part.y - p.y) < 32 && Math.abs(part.x - p.x) < 18
    : Math.abs(part.x - p.x) < 32 && Math.abs(part.y - p.y) < 18)
  const vertical = lanes.filter(s => !s.horizontal)
  for (const h of lanes.filter(s => s.horizontal)) {
    for (const v of vertical) {
      const p = { x: v.at, y: h.at }
      if (p.x < h.from - tolerance || p.x > h.to + tolerance ||
          p.y < v.from - tolerance || p.y > v.to + tolerance || insideBody(p)) {
        continue
      }
      const id = add(p)
      h.vertices.push(id)
      v.vertices.push(id)
    }
  }
  for (const line of lanes) {
    const along = (id: number) => line.horizontal ? nodes[id].x : nodes[id].y
    line.vertices.sort((a, b) => along(a) - along(b))
    for (let i = 1; i < line.vertices.length; i++) {
      link(line.vertices[i - 1], line.vertices[i])
    }
  }
  for (const [a, b] of ties) {
    link(a, b)
  }

  const used = new Set<number>(), tree = nodes.map(() => new Set<number>())
  const connect = (a: number, b: number) => {
    tree[a].add(b)
    tree[b].add(a)
  }
  for (const [net, pins] of nets.entries()) {
    const reached = new Set([pinNodes.get(pins[0]) as number])
    const edges: [number, number][] = []
    let complete = true
    for (const pin of pins.slice(1)) {
      const start = pinNodes.get(pin) as number
      if (reached.has(start)) {
        continue
      }
      const queue = [start], distances = new Float64Array(nodes.length).fill(Infinity), previous = new Int32Array(nodes.length)
      distances[start] = 0
      let end: number | undefined
      while (queue.length) {
        let best = 0
        for (let k = 1; k < queue.length; k++) {
          if (distances[queue[k]] < distances[queue[best]]) {
            best = k
          }
        }
        const current = queue.splice(best, 1)[0]
        if (reached.has(current)) {
          end = current
          break
        }
        for (const next of nodes[current].adjacent) {
          const other = nodes[next]
          if (used.has(next) || (other.pin && netOf.get(other.pin) !== net)) {
            continue
          }
          const distance = distances[current] + Math.abs(other.x - nodes[current].x) + Math.abs(other.y - nodes[current].y) + 0.01
          if (distance < distances[next]) {
            distances[next] = distance
            previous[next] = current
            if (!queue.includes(next)) {
              queue.push(next)
            }
          }
        }
      }
      if (end === undefined) {
        complete = false
        break
      }
      let cursor: number = end
      while (cursor !== start) {
        const next = previous[cursor]
        edges.push([cursor, next])
        reached.add(next)
        cursor = next
      }
    }
    for (const hint of bridges.filter(h => h.netIdx === net)) {
      const origin = pinNodes.get(hint.pin)
      if (!complete || origin === undefined || ![...reached].some(id =>
        (nodes[id].y - nodes[origin].y) * (hint.side === 'above' ? -1 : 1) > 18)) {
        return
      }
    }
    if (complete) {
      for (const [a, b] of edges) {
        connect(a, b)
      }
      for (const id of reached) {
        used.add(id)
      }
    } else {
      // Only this untraced node is routed from its confirmed pins by the editor's regular router.
      const remaining = pins.map(pin => pinNodes.get(pin) as number)
      const joined = remaining.splice(0, 1)
      while (remaining.length) {
        let shortest = Infinity, from = joined[0], index = 0
        for (const id of joined) {
          remaining.forEach((other, i) => {
            const distance = Math.abs(nodes[id].x - nodes[other].x) + Math.abs(nodes[id].y - nodes[other].y)
            if (distance < shortest) {
              shortest = distance
              from = id
              index = i
            }
          })
        }
        const next = remaining.splice(index, 1)[0]
        connect(from, next)
        joined.push(next)
      }
    }
  }
  const ends = new Map<number, string>(), ids = new Set(parts.map(p => p.id))
  const extra: Piece[] = []
  let serial = 0
  for (const [id, edges] of tree.entries()) {
    if (!edges.size) {
      continue
    }
    const node = nodes[id]
    if (node.pin) {
      ends.set(id, node.pin)
      continue
    }
    if (edges.size === 2) {
      const [a, b] = [...edges].map(key => nodes[key])
      if (Math.max(a.x, b.x, node.x) - Math.min(a.x, b.x, node.x) <= tolerance ||
          Math.max(a.y, b.y, node.y) - Math.min(a.y, b.y, node.y) <= tolerance) {
        continue
      }
    }
    let name: string
    do { name = 'Jnet' + ++serial } while (ids.has(name))
    ids.add(name)
    if (ids.size > 80 || node.x < 0 || node.y < 0) {
      return
    }
    extra.push({ id: name, kind: 'junction', name: '接线点', closed: true, x: node.x, y: node.y })
    ends.set(id, name + '.a')
  }
  const wires: Wire[] = []
  for (const [id, terminal] of ends) {
    for (const neighbor of tree[id]) {
      let previous = id, current = neighbor
      while (!ends.has(current)) {
        const [a, b] = tree[current]
        const next = a === previous ? b : a
        previous = current
        current = next
      }
      if (id < current) {
        wires.push([terminal, ends.get(current) as string])
      }
    }
  }
  return { ...graph, changes: undefined, parts: [...parts, ...extra], wires }
}
