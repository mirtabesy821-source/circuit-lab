import { VIEW_WIDTH, type Point } from './board.js'
import { portsFor, RHEOSTAT_WIPER_Y } from './teachingParts.js'
import { terminals, type Piece, type Wire } from './editorGraph.js'

type Segment = { a: Point; b: Point }
type Box = { left: number; right: number; top: number; bottom: number; pin?: string }
type Path = { points: Point[]; segments: Segment[]; cost: number; blocked: boolean }
type Track = { wire: Wire; options: Path[] }
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y
const length = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
const between = (n: number, a: number, b: number) => n >= Math.min(a, b) && n <= Math.max(a, b)
const pointAt = (p: Point) => p.x + ' ' + p.y

// An intersection is a point or a positive length of coincident wire.
function intersection(s: Segment, t: Segment): Point | number | undefined {
  const h = s.a.y === s.b.y,
    k = t.a.y === t.b.y
  if (h !== k) {
    const [row, col] = h ? [s, t] : [t, s]
    if (between(col.a.x, row.a.x, row.b.x) && between(row.a.y, col.a.y, col.b.y)) {
      return { x: col.a.x, y: row.a.y }
    }
    return undefined
  }
  const along = h ? 'x' : 'y',
    across = h ? 'y' : 'x'
  if (s.a[across] !== t.a[across]) {
    return undefined
  }
  const lo = Math.max(Math.min(s.a[along], s.b[along]), Math.min(t.a[along], t.b[along]))
  const hi = Math.min(Math.max(s.a[along], s.b[along]), Math.max(t.a[along], t.b[along]))
  if (hi < lo) {
    return undefined
  }
  return hi === lo ? { ...s.a, [along]: lo } : hi - lo
}

function inBox({ a, b }: Segment, box: Box) {
  return (
    Math.min(a.x, b.x) < box.right &&
    Math.max(a.x, b.x) > box.left &&
    Math.min(a.y, b.y) < box.bottom &&
    Math.max(a.y, b.y) > box.top
  )
}
function optionsFor(start: Point, end: Point, wire: Wire, boxes: Box[], height: number): Path[] {
  const options: Path[] = []
  const seen = new Set<string>()
  const obstacles = boxes.filter((box) => !box.pin || !wire.includes(box.pin))
  function add(raw: Point[]) {
    const points: Point[] = []
    for (const p of raw) {
      const b = points.at(-1),
        a = points.at(-2)
      if (b && same(b, p)) {
        continue
      }
      if (a && b && ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y))) {
        if (length(a, p) < length(a, b) + length(b, p)) {
          return
        }
        points.pop()
      }
      points.push(p)
    }
    if (points.length < 2) {
      return
    }
    const signature = points.map(pointAt).join(';')
    if (seen.has(signature)) {
      return
    }
    seen.add(signature)
    const segments = points.slice(1).map((b, i) => ({ a: points[i], b }))
    if (
      segments.some((s, i) => segments.slice(i + 2).some((t) => intersection(s, t) !== undefined))
    ) {
      return
    }
    const hits = segments.reduce((n, s) => n + obstacles.filter((box) => inBox(s, box)).length, 0)
    const cost =
      hits * 1e7 + segments.reduce((n, s) => n + length(s.a, s.b), 0) + 14 * (segments.length - 1)
    options.push({ points, segments, cost, blocked: hits > 0 })
  }
  const xTracks = new Set([4, VIEW_WIDTH - 4, start.x, end.x, (start.x + end.x) / 2])
  const yTracks = new Set([32, height - 5, start.y, end.y, (start.y + end.y) / 2])
  for (const b of obstacles) {
    if (b.pin) {
      continue
    }
    xTracks.add(Math.max(3, b.left - 7))
    xTracks.add(Math.min(VIEW_WIDTH - 3, b.right + 7))
    yTracks.add(Math.max(30, b.top - 6))
    yTracks.add(Math.min(height - 3, b.bottom + 6))
  }
  // Keep the perimeter, endpoint tracks and nearest obstacle corridors on a densely populated board.
  function nearby(tracks: Set<number>, from: number, to: number) {
    if (tracks.size <= 23) {
      return tracks
    }
    const all = [...tracks],
      kept = new Set(all.slice(0, 5))
    for (const ref of [from, (from + to) / 2, to]) {
      for (const v of all.sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref)).slice(0, 6)) {
        kept.add(v)
      }
    }
    return kept
  }
  const xs = nearby(xTracks, start.x, end.x),
    ys = nearby(yTracks, start.y, end.y)
  for (const x of xs) {
    add([start, { x, y: start.y }, { x, y: end.y }, end])
  }
  for (const y of ys) {
    add([start, { x: start.x, y }, { x: end.x, y }, end])
  }
  const exits = (p: Point) => [
    ...new Set([p.x, Math.max(3, p.x - 10), Math.min(VIEW_WIDTH - 3, p.x + 10), 4, VIEW_WIDTH - 4]),
  ]
  for (const x of exits(start)) {
    for (const z of exits(end)) {
      for (const y of ys) {
        add([start, { x, y: start.y }, { x, y }, { x: z, y }, { x: z, y: end.y }, end])
      }
    }
  }
  // Separate conductors that leave collinear terminals or parallel rows on different tracks.
  const levels = (p: Point) => [Math.max(30, p.y - 12), Math.min(height - 3, p.y + 12)]
  for (const y of levels(start)) {
    for (const z of levels(end)) {
      for (const x of xs) {
        add([start, { x: start.x, y }, { x, y }, { x, y: z }, { x: end.x, y: z }, end])
      }
    }
  }
  if (!options.length) {
    options.push({ points: [start, end], segments: [], cost: 1e7, blocked: true })
  }
  return options.sort((a, b) => a.cost - b.cost)
}

// A shared coordinate is a junction only if both wire records identify that exact terminal.
function contactCost(path: Path, other: Path, shared: Point[]) {
  let cost = 0
  for (const s of path.segments) {
    for (const t of other.segments) {
      const hit = intersection(s, t)
      if (hit === undefined) {
        continue
      }
      if (typeof hit === 'number') {
        cost += 1e6 + hit
      } else if (!shared.some((p) => same(p, hit))) {
        const corner = [s.a, s.b, t.a, t.b].some((p) => length(p, hit) < 7)
        cost += corner ? 1e5 : 1e4
      }
    }
  }
  return cost
}

export function routeCircuit(parts: Piece[], wires: Wire[], height: number) {
  const pins = new Map<string, Point>(),
    boxes: Box[] = []
  for (const p of parts) {
    const ports = portsFor(p.kind, p.rotation)
    for (const [i, pin] of terminals(p).entries()) {
      const port = ports[i],
        x = p.x + port.x,
        y = p.y + port.y
      pins.set(pin, { x, y })
      boxes.push({ left: x - 3, right: x + 3, top: y - 3, bottom: y + 3, pin })
    }
    if (p.kind !== 'junction') {
      const top = p.kind === 'rheostat' ? p.y + RHEOSTAT_WIPER_Y : p.y - 30
      boxes.push({ left: p.x - 34, right: p.x + 34, top, bottom: p.y + 24 })
      const label = Math.max(27, Math.min(82, 5 * (p.name.length + p.id.length + 5)))
      if (p.rotation === 270) {
        boxes.push({ left: p.x + 34, right: p.x + 34 + 2 * label, top: p.y - 9, bottom: p.y + 9 })
      } else {
        const labelTop = p.y + (p.kind === 'voltmeter' ? -46 : 29)
        boxes.push({ left: p.x - label, right: p.x + label, top: labelTop, bottom: labelTop + 16 })
      }
    }
  }
  function pinPoint(pin: string) {
    const p = pins.get(pin)
    if (!p) {
      throw new Error('导线端子缺失：' + pin)
    }
    return p
  }
  const shared = (i: number, j: number) =>
    wires[i].filter((pin) => wires[j].includes(pin)).map(pinPoint)
  // Textbook bus layouts already have aligned stubs. Test the entire layout before searching detours.
  const straight: Path[] = []
  for (const [i, wire] of wires.entries()) {
    const a = pinPoint(wire[0]),
      b = pinPoint(wire[1]),
      segment = { a, b }
    if (
      same(a, b) ||
      (a.x !== b.x && a.y !== b.y) ||
      boxes.some((box) => (!box.pin || !wire.includes(box.pin)) && inBox(segment, box))
    ) {
      break
    }
    const path = { points: [a, b], segments: [segment], cost: length(a, b), blocked: false }
    if (straight.some((p, j) => contactCost(path, p, shared(i, j)) > 0)) {
      break
    }
    straight.push(path)
  }
  if (straight.length === wires.length) {
    return {
      pins,
      crowded: false,
      routes: straight.map(({ points }) => {
        const full = 'M' + points.map(pointAt).join(' L')
        return { points, full, visible: full }
      }),
    }
  }
  const tracks: Track[] = wires.map((wire) => ({
    wire,
    options: optionsFor(pinPoint(wire[0]), pinPoint(wire[1]), wire, boxes, height),
  }))
  function plan(order: number[]) {
    const chosen = new Map<number, Path>()
    let total = 0
    for (const i of order) {
      const occupied = Array.from(chosen, ([j, path]) => ({ path, common: shared(i, j) }))
      let best = tracks[i].options[0],
        score = Infinity
      for (const candidate of tracks[i].options) {
        let n = candidate.cost
        if (n >= score) {
          break
        }
        for (const other of occupied) {
          n += contactCost(candidate, other.path, other.common)
          if (n >= score) {
            break
          }
        }
        if (n < score) {
          best = candidate
          score = n
        }
      }
      chosen.set(i, best)
      total += score
    }
    return { chosen, total }
  }
  const order = tracks
    .map((_, i) => i)
    .sort(
      (i, j) =>
        tracks[i].options[0].cost - tracks[j].options[0].cost ||
        wires[i].join().localeCompare(wires[j].join())
    )
  let best = plan(order)
  if (best.total - order.reduce((sum, i) => sum + tracks[i].options[0].cost, 0) >= 1e4) {
    const reverse = plan([...order].reverse())
    if (reverse.total < best.total) {
      best = reverse
    }
  }
  const chosen = wires.map((_, i) => best.chosen.get(i) as Path)
  const gaps = chosen.map((p) => p.segments.map(() => [] as Point[]))
  let crowded = chosen.some((p) => p.blocked)
  for (let i = 0; i < chosen.length; i++) {
    for (let j = 0; j < i; j++) {
      const common = shared(i, j)
      for (const [k, s] of chosen[i].segments.entries()) {
        for (const [l, t] of chosen[j].segments.entries()) {
          const p = intersection(s, t)
          if (p === undefined || (typeof p !== 'number' && common.some((q) => same(q, p)))) {
            continue
          }
          if (typeof p === 'number') {
            crowded = true
            continue
          }
          if (length(p, s.a) >= 6 && length(p, s.b) >= 6) {
            gaps[i][k].push(p)
          } else if (length(p, t.a) >= 6 && length(p, t.b) >= 6) {
            gaps[j][l].push(p)
          } else {
            crowded = true
          }
        }
      }
    }
  }
  const routes = chosen.map((path, i) => {
    const full = 'M' + path.points.map(pointAt).join(' L')
    let visible = 'M' + pointAt(path.points[0])
    path.segments.forEach(({ a, b }, k) => {
      const dx = Math.sign(b.x - a.x),
        dy = Math.sign(b.y - a.y)
      let last = -Infinity
      for (const p of gaps[i][k].sort((p, q) => length(a, p) - length(a, q))) {
        const at = length(a, p)
        if (at === last) {
          continue
        }
        if (at - last >= 10) {
          visible += ' L' + pointAt({ x: p.x - 5 * dx, y: p.y - 5 * dy })
        }
        visible += ' M' + pointAt({ x: p.x + 5 * dx, y: p.y + 5 * dy })
        last = at
      }
      visible += ' L' + pointAt(b)
    })
    return { full, visible, points: path.points }
  })
  return { pins, routes, crowded }
}
