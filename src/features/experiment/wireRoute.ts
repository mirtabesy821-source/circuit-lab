import { VIEW_WIDTH, type Point } from './board.js'
import { portsFor, RHEOSTAT_WIPER_Y } from './teachingParts.js'
import { partInsets, terminals, type Piece, type Wire } from './editorGraph.js'
import { captionBounds, planPartCaptions } from './partCaption.js'

type Segment = { a: Point; b: Point }
type Box = { left: number; right: number; top: number; bottom: number; pin?: string }
type PreviewObstacle = Box | (Box & { segment: Segment; wire: Wire })
type Path = { points: Point[]; segments: Segment[]; cost: number; blocked: boolean }
type Track = { wire: Wire; options: Path[] }
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y
const length = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
const between = (n: number, a: number, b: number) => n >= Math.min(a, b) && n <= Math.max(a, b)
const pointAt = (p: Point) => p.x + ' ' + p.y

export function routingSheet(parts: readonly Piece[]) {
  let width = VIEW_WIDTH, height = 235
  for (const p of parts) {
    const inset = partInsets(p.kind, p.rotation)
    // Leave room beyond the last terminal for the router's outer return tracks.
    width = Math.max(width, p.x + inset.right + 32)
    height = Math.max(height, p.y + inset.bottom + 16)
  }
  return { width, height }
}

export function nearestWirePoint(points: Point[], target: Point, radius = Infinity) {
  let nearest: { point: Point; direction: Point; distance: number } | undefined
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    const dx = b.x - a.x, dy = b.y - a.y
    const squared = dx * dx + dy * dy
    if (!squared) {
      continue
    }
    const t = Math.max(0, Math.min(1, ((target.x - a.x) * dx + (target.y - a.y) * dy) / squared))
    const point = { x: a.x + t * dx, y: a.y + t * dy }
    const distance = Math.hypot(target.x - point.x, target.y - point.y)
    if (distance <= radius && (!nearest || distance < nearest.distance)) {
      nearest = { point, direction: { x: dx, y: dy }, distance }
    }
  }
  return nearest
}

function arrowOn(a: Point, b: Point) {
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
  }
}

// Trim each corner and bow the free span. Both ends stay anchored to the original terminals.
function traceLead(points: Point[], height: number, width: number, curve: (control: Point, end: Point) => void) {
  let longest = 0
  let arrow
  const inset = (a: Point, b: Point, amount: number) => ({
    x: a.x + Math.sign(b.x - a.x) * amount,
    y: a.y + Math.sign(b.y - a.y) * amount,
  })
  const radius = (i: number) =>
    i === 0 || i === points.length - 1
      ? 0
      : Math.min(14, length(points[i - 1], points[i]) / 3, length(points[i], points[i + 1]) / 3)
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1],
      q = points[i]
    const a = inset(p, q, radius(i - 1)),
      b = inset(q, p, radius(i))
    const span = length(a, b),
      center = arrowOn(a, b)
    // Short leads bunch up as the ends approach, longer runs pull straighter.
    const slack = Math.min(span * 0.24, 16, 1300 / Math.max(span, 1))
    const dx = p.x === q.x ? (p.x > width / 2 ? -slack : slack) : 0
    const dy = p.y === q.y ? (p.y > height - 20 ? -slack : slack) : 0
    if (i > 1) {
      curve(p, a)
    }
    curve({ x: center.x + dx, y: center.y + dy }, b)
    if (span > longest && span >= 12) {
      longest = span
      arrow = { ...center, x: center.x + dx / 2, y: center.y + dy / 2 }
    }
  }
  return arrow
}

function physicalLead(points: Point[], height: number, width: number) {
  let d = 'M' + pointAt(points[0])
  const arrow = traceLead(points, height, width, (control, end) => {
    d += ' Q' + pointAt(control) + ' ' + pointAt(end)
  })
  return { d, arrow }
}

export function physicalWirePoints(points: Point[], height: number, width: number) {
  const samples = [points[0]]
  traceLead(points, height, width, (control, end) => {
    const start = samples[samples.length - 1]
    // Slack and corner radius are capped at 16 units; four chords track the curve within one unit.
    for (let i = 1; i <= 4; i++) {
      const t = i / 4, u = 1 - t
      samples.push({
        x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
        y: u * u * start.y + 2 * u * t * control.y + t * t * end.y,
      })
    }
  })
  return samples
}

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

// Compare a few orthogonal corridors per pointer event. The full router can refine crossings on release.
function previewPath(
  a: Point, b: Point, wire: Wire, boxesAlong: (s: Segment) => PreviewObstacle[], height: number, width: number
): Path {
  const blockers = new Set<Box>()
  function score(raw: Point[], collect = false) {
    const points = raw.filter((p, i) => !i || !same(p, raw[i - 1]))
    const segments = points.slice(1).map((end, i) => ({ a: points[i], b: end }))
    let cost = 20 * segments.length
    let blocked = false
    let contact = false
    for (const s of segments) {
      cost += length(s.a, s.b)
      for (const box of boxesAlong(s)) {
        if ('segment' in box) {
          const hit = intersection(s, box.segment)
          if (hit === undefined || (typeof hit !== 'number' && (
            (same(a, hit) && box.wire.includes(wire[0])) ||
            (same(b, hit) && box.wire.includes(wire[1]))
          ))) {
            continue
          }
          cost += contactPenalty(s, box.segment, hit)
          contact = true
        } else {
          if ((box.pin && wire.includes(box.pin)) || !inBox(s, box)) {
            continue
          }
          cost += 1e7
          blocked = true
        }
        if (collect) {
          blockers.add(box)
        }
      }
    }
    return { points, segments, cost, blocked, contact }
  }
  let best = score([a, { x: a.x, y: b.y }, b], true)
  function consider(points: Point[], collect = false) {
    const candidate = score(points, collect)
    if (candidate.blocked !== best.blocked ? !candidate.blocked : candidate.cost < best.cost) {
      best = candidate
    }
  }
  if ((best.blocked || best.contact) && a.x !== b.x && a.y !== b.y) {
    consider([a, { x: b.x, y: a.y }, b], true)
  }
  if (best.blocked || best.contact) {
    const obstacles = [...blockers]
    const xs = [(a.x + b.x) / 2, Math.min(...obstacles.map((box) => box.left)) - 8, Math.max(...obstacles.map((box) => box.right)) + 8]
    const ys = [(a.y + b.y) / 2, Math.min(...obstacles.map((box) => box.top)) - 8, Math.max(...obstacles.map((box) => box.bottom)) + 8]
    for (const x of xs) {
      if (x >= 3 && x <= width - 3 && a.y !== b.y) {
        consider([a, { x, y: a.y }, { x, y: b.y }, b])
      }
    }
    for (const y of ys) {
      if (y >= 3 && y <= height - 3 && a.x !== b.x) {
        consider([a, { x: a.x, y }, { x: b.x, y }, b])
      }
    }
  }
  return best
}

function indexObstacles(boxes: Box[]) {
  function axis(low: 'left' | 'top', high: 'right' | 'bottom') {
    const groups = new Map<number, PreviewObstacle[]>()
    const limit = 512
    const extent = boxes.reduce((n, box) => Math.max(n, Math.abs(box[low]), Math.abs(box[high])), 0)
    const size = Math.max(48, extent / limit)
    // A settled detour may extend beyond all current parts. Its outer bucket still uses exact intersection tests.
    const bucket = (value: number) => Math.max(-limit, Math.min(limit, Math.floor(value / size)))
    return {
      at: (value: number) => groups.get(bucket(value)) ?? [],
      add(box: PreviewObstacle) {
        const last = bucket(box[high])
        for (let i = bucket(box[low]); i <= last; i++) {
          const group = groups.get(i)
          if (group) {
            group.push(box)
          } else {
            groups.set(i, [box])
          }
        }
      }
    }
  }
  const rows = axis('top', 'bottom'), columns = axis('left', 'right')
  function add(box: PreviewObstacle) {
    rows.add(box)
    columns.add(box)
  }
  boxes.forEach(add)
  const along = ({ a, b }: Segment) => a.y === b.y ? rows.at(a.y) : columns.at(a.x)
  return { add, along }
}

function optionsFor(
  start: Point, end: Point, wire: Wire, boxes: Box[], height: number, width: number, tight: boolean
): Path[] {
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
    const shortSegs =
      length(start, end) >= 28 && segments.length > 1
        ? segments.filter((s) => length(s.a, s.b) < 14).length
        : 0
    const cost =
      hits * 1e7 +
      segments.reduce((n, s) => n + length(s.a, s.b), 0) +
      48 * (segments.length - 1) +
      35 * shortSegs
    options.push({ points, segments, cost, blocked: hits > 0 })
  }
  const xTracks = new Set([
    4,
    12,
    20,
    width - 20,
    width - 12,
    width - 4,
    start.x,
    end.x,
    (start.x + end.x) / 2,
  ])
  const yTracks = new Set([
    30,
    38,
    height - 13,
    height - 5,
    start.y,
    end.y,
    (start.y + end.y) / 2,
  ])
  if (tight) {
    yTracks.add(3)
    yTracks.add(12)
  }
  for (const b of obstacles) {
    if (b.pin) {
      continue
    }
    // A narrow channel between two padded symbol or caption boxes can still be open.
    if (tight) {
      xTracks.add(Math.max(3, Math.min(width - 3, b.left)))
      xTracks.add(Math.max(3, Math.min(width - 3, b.right)))
      yTracks.add(Math.max(3, Math.min(height - 3, b.top)))
      yTracks.add(Math.max(3, Math.min(height - 3, b.bottom)))
    }
    xTracks.add(Math.max(3, b.left - 7))
    xTracks.add(Math.min(width - 3, b.right + 7))
    yTracks.add(Math.max(tight ? 3 : 30, b.top - 6))
    yTracks.add(Math.min(height - 3, b.bottom + 6))
  }
  // Keep the perimeter, endpoint tracks and nearest obstacle corridors on a densely populated board.
  function nearby(tracks: Set<number>, from: number, to: number) {
    if (tracks.size <= 31) {
      return tracks
    }
    const all = [...tracks],
      kept = new Set(all.slice(0, 10))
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
    ...new Set([p.x, Math.max(3, p.x - 10), Math.min(width - 3, p.x + 10), 4, width - 4]),
  ]
  for (const x of exits(start)) {
    for (const z of exits(end)) {
      for (const y of ys) {
        add([start, { x, y: start.y }, { x, y }, { x: z, y }, { x: z, y: end.y }, end])
      }
    }
  }
  // Separate conductors that leave collinear terminals or parallel rows on different tracks.
  const levels = (p: Point) => [
    ...new Set([p.y, ...(tight ? [Math.max(3, p.y - 30), Math.min(height - 3, p.y + 24)] : []),
      Math.max(tight ? 3 : 30, p.y - 12), Math.min(height - 3, p.y + 12)]),
  ]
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

function contactPenalty(s: Segment, t: Segment, hit: Point | number) {
  if (typeof hit === 'number') {
    return 1e6 + hit
  }
  const corner = length(s.a, hit) < 7 || length(s.b, hit) < 7 ||
    length(t.a, hit) < 7 || length(t.b, hit) < 7
  return corner ? 2e5 : 5e4
}

// A shared coordinate is a junction only if both wire records identify that exact terminal.
function contactCost(path: Path, other: Path, shared: Point[]) {
  let cost = 0
  for (const s of path.segments) {
    for (const t of other.segments) {
      const hit = intersection(s, t)
      if (hit === undefined || (typeof hit !== 'number' && shared.some((p) => same(p, hit)))) {
        continue
      }
      cost += contactPenalty(s, t, hit)
    }
  }
  return cost
}

class MinHeap {
  private items: { state: number; score: number }[] = []
  get size() {
    return this.items.length
  }
  push(state: number, score: number) {
    this.items.push({ state, score })
    let i = this.items.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.items[p].score <= this.items[i].score) {
        break
      }
      const tmp = this.items[p]
      this.items[p] = this.items[i]
      this.items[i] = tmp
      i = p
    }
  }
  pop() {
    const top = this.items[0]
    const last = this.items.pop()
    if (last && this.items.length > 0) {
      this.items[0] = last
      let i = 0
      const n = this.items.length
      while (true) {
        const l = 2 * i + 1,
          r = l + 1
        let smallest = i
        if (l < n && this.items[l].score < this.items[smallest].score) {
          smallest = l
        }
        if (r < n && this.items[r].score < this.items[smallest].score) {
          smallest = r
        }
        if (smallest === i) {
          break
        }
        const tmp = this.items[i]
        this.items[i] = this.items[smallest]
        this.items[smallest] = tmp
        i = smallest
      }
    }
    return top
  }
}

// Search the remaining free corridors when the fixed candidate shapes cannot avoid another wire.
function detour(
  start: Point,
  end: Point,
  boxes: Box[],
  occupied: { path: Path; common: Point[] }[],
  height: number,
  width: number
): Path | undefined {
  const xs = new Set([3, 11, 19, width - 19, width - 11, width - 3, start.x, end.x])
  const ys = new Set([3, 11, 30, 38, height - 19, height - 11, height - 3, start.y, end.y])
  function tracks(x: number, y: number, offsets: readonly number[]) {
    for (const offset of offsets) {
      xs.add(Math.max(3, Math.min(width - 3, x + offset)))
      ys.add(Math.max(3, Math.min(height - 3, y + offset)))
    }
  }
  for (const b of boxes) {
    tracks(b.left, b.top, [-7, 7])
    tracks(b.right, b.bottom, [-7, 7])
  }
  for (const { path } of occupied) {
    for (const p of path.points) {
      tracks(p.x, p.y, [-7, 7, -15, 15])
    }
  }
  const x = [...xs].sort((a, b) => a - b),
    y = [...ys].sort((a, b) => a - b)
  const point = (i: number) => ({ x: x[i % x.length], y: y[Math.floor(i / x.length)] })
  const index = (p: Point) => y.indexOf(p.y) * x.length + x.indexOf(p.x)
  const origin = index(start),
    goal = index(end)
  const parent = new Map<number, number>(),
    cost = new Float64Array(2 * x.length * y.length).fill(Infinity)
  // Each grid cell has horizontal and vertical arrival states so a bend has an explicit cost.
  const heap = new MinHeap()
  heap.push(2 * origin, 0)
  heap.push(2 * origin + 1, 0)
  cost[2 * origin] = 0
  cost[2 * origin + 1] = 0
  // Bound interactive routing work on crowded, user-drawn boards. Residual crossings retain gaps.
  for (let expanded = 0; heap.size && expanded < 6000; expanded++) {
    const entry = heap.pop()
    const state = entry.state
    const i = Math.floor(state / 2),
      a = point(i)
    if (entry.score > cost[state] + length(a, end) + 1e-6) {
      continue
    }
    if (i === goal) {
      const points: Point[] = []
      for (let k: number | undefined = state; k !== undefined; k = parent.get(k)) {
        const p = point(Math.floor(k / 2)),
          last = points.at(-1),
          prev = points.at(-2)
        if (
          last &&
          prev &&
          ((p.x === last.x && p.x === prev.x) || (p.y === last.y && p.y === prev.y))
        ) {
          points.pop()
        }
        points.push(p)
      }
      points.reverse()
      const segments = points.slice(1).map((b, k) => ({ a: points[k], b }))
      return {
        points,
        segments,
        cost:
          segments.reduce((n, s) => n + length(s.a, s.b), 0) + 48 * Math.max(0, segments.length - 1),
        blocked: false,
      }
    }
    for (const [j, axis] of [
      [i - 1, 0],
      [i + 1, 0],
      [i - x.length, 1],
      [i + x.length, 1],
    ]) {
      if (
        j < 0 ||
        j >= x.length * y.length ||
        (axis === 0 && Math.floor(j / x.length) !== Math.floor(i / x.length))
      ) {
        continue
      }
      const b = point(j),
        next = 2 * j + axis,
        segment = { a, b }
      const g = cost[state] + length(a, b) + (state % 2 === axis ? 0 : 48)
      if (g >= cost[next] || boxes.some((box) => inBox(segment, box))) {
        continue
      }
      if (
        occupied.some(({ path, common }) =>
          path.segments.some((other) => {
            const hit = intersection(segment, other)
            return (
              hit !== undefined && (typeof hit === 'number' || !common.some((p) => same(p, hit)))
            )
          })
        )
      ) {
        continue
      }
      cost[next] = g
      parent.set(next, state)
      heap.push(next, g + length(b, end))
    }
  }
  return undefined
}

export function routeCircuit(
  parts: Piece[],
  wires: Wire[],
  height: number,
  width = VIEW_WIDTH,
  options?: { fast?: boolean; settled?: readonly { points: Point[] }[] }
) {
  const { labels, measurement } = planPartCaptions(parts, width)
  const pins = new Map<string, Point>(),
    boxes: Box[] = []
  for (const p of parts) {
    const ports = portsFor(p.kind, p.rotation, p.flipped)
    for (const [i, pin] of terminals(p).entries()) {
      const port = ports[i],
        x = p.x + port.x,
        y = p.y + port.y
      pins.set(pin, { x, y })
      // Include the short visible lead between the socket and the symbol body.
      const leadX = p.rotation ? x : x - Math.sign(port.x) * 5
      const leadY = p.rotation ? y - Math.sign(port.y) * 5 : y
      boxes.push({
        left: Math.min(x - 3, leadX), right: Math.max(x + 3, leadX),
        top: Math.min(y - 3, leadY), bottom: Math.max(y + 3, leadY), pin,
      })
    }
    if (p.kind !== 'junction') {
      const top = p.kind === 'rheostat' ? RHEOSTAT_WIPER_Y : -30
      // The body rotates with its leads; captions remain upright on the sheet.
      boxes.push(p.rotation
        ? { left: p.x + top, right: p.x + 24, top: p.y - 34, bottom: p.y + 34 }
        : { left: p.x - 34, right: p.x + 34, top: p.y + top, bottom: p.y + 24 })
      boxes.push(...Object.values(labels.get(p.id) ?? {}).map(captionBounds))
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
  if (options?.fast) {
    const obstacles = indexObstacles(boxes)
    const paths: Path[] = []
    const straight: number[] = [], bent: number[] = []
    const reserve = (path: Path, i: number) => {
      for (const segment of path.segments) {
        const { a, b } = segment
        obstacles.add({
          left: Math.min(a.x, b.x), right: Math.max(a.x, b.x),
          top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y),
          segment, wire: wires[i],
        })
      }
    }
    for (const [i, wire] of wires.entries()) {
      const [from, to] = wire
      const a = pinPoint(from), b = pinPoint(to)
      const points = options.settled?.[i]?.points
      if (points && same(points[0], a) && same(points[points.length - 1], b)) {
        const segments = points.slice(1).map((end, j) => ({ a: points[j], b: end }))
        if (!segments.some((s) => obstacles.along(s).some((box) =>
          (!box.pin || !wire.includes(box.pin)) && inBox(s, box)))) {
          paths[i] = { points, segments, cost: 0, blocked: false }
          continue
        }
      }
      const pending = a.x === b.x || a.y === b.y ? straight : bent
      pending.push(i)
    }
    // Fixed leads reserve their corridors before any moving lead chooses a bend.
    paths.forEach(reserve)
    for (const i of [...straight, ...bent]) {
      const wire = wires[i]
      paths[i] = previewPath(pinPoint(wire[0]), pinPoint(wire[1]), wire, obstacles.along, height, width)
      reserve(paths[i], i)
    }
    return { pins, labels, measurement, ...renderRoutes(paths, shared, height, width) }
  }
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
      labels,
      measurement,
      crowded: false,
      routes: straight.map(({ points }) => {
        const full = 'M' + points.map(pointAt).join(' L')
        return {
          points,
          full,
          visible: full,
          lead: physicalLead(points, height, width),
          arrow: length(points[0], points[1]) >= 12 ? arrowOn(points[0], points[1]) : undefined,
        }
      }),
    }
  }
  const route = (tight: boolean) => renderRoutes(
    settlePaths(wires, pinPoint, boxes, shared, height, width, tight), shared, height, width
  )
  const ordinary = route(false)
  const defects = (result: typeof ordinary) => result.routes.reduce(
    (count, wire) => count + wire.visible.split(' M').length - 1, result.crowded ? 1e6 : 0
  )
  const score = defects(ordinary)
  if (score && wires.length <= 36) {
    const refined = route(true)
    if (defects(refined) < score) {
      return { pins, labels, measurement, ...refined }
    }
  }
  return { pins, labels, measurement, ...ordinary }
}

function settlePaths(
  wires: Wire[], pinPoint: (pin: string) => Point, boxes: Box[],
  shared: (i: number, j: number) => Point[], height: number, width: number, tight: boolean
) {
  const tracks: Track[] = wires.map((wire) => ({
    wire,
    options: optionsFor(pinPoint(wire[0]), pinPoint(wire[1]), wire, boxes, height, width, tight),
  }))
  function plan(order: number[]) {
    const chosen: Path[] = []
    let total = 0
    for (const [step, i] of order.entries()) {
      const occupied = order
        .slice(0, step)
        .map((j) => ({ path: chosen[j], common: shared(i, j) }))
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
      chosen[i] = best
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
  const lowerBound = order.reduce((sum, i) => sum + tracks[i].options[0].cost, 0)
  if (best.total - lowerBound >= 1e4) {
    const reverse = plan([...order].reverse())
    if (reverse.total < best.total) {
      best = reverse
    }
    const bySpanDesc = [...order].sort(
      (i, j) =>
        length(pinPoint(wires[j][0]), pinPoint(wires[j][1])) -
          length(pinPoint(wires[i][0]), pinPoint(wires[i][1])) ||
        wires[i].join().localeCompare(wires[j].join())
    )
    const spanOrder = plan(bySpanDesc)
    if (spanOrder.total < best.total) {
      best = spanOrder
    }
    const countCrossings = (paths: Path[]) => {
      let count = 0
      let pathCost = 0
      for (let i = 0; i < paths.length; i++) {
        pathCost += paths[i].cost
        for (let j = 0; j < i; j++) {
          if (contactCost(paths[i], paths[j], shared(i, j)) > 0) {
            count++
          }
        }
      }
      return { count, pathCost }
    }
    const tryReroute = (subset: number[], base: Path[]) => {
      const candidate = [...base]
      const subsetSet = new Set(subset)
      for (const idx of subset) {
        const occupied = order
          .filter((j) => j !== idx && !subsetSet.has(j))
          .map((j) => ({ path: candidate[j], common: shared(idx, j) }))
        const [a, b] = wires[idx]
        const replacement = detour(
          pinPoint(a),
          pinPoint(b),
          boxes.filter((box) => !box.pin || !wires[idx].includes(box.pin)),
          occupied,
          height,
          width
        )
        if (!replacement) {
          return undefined
        }
        candidate[idx] = replacement
        subsetSet.delete(idx)
      }
      return candidate
    }
    // Re-route conflicted wires and perform multi-round rip-up & reroute on residual crossings.
    if (best.total - lowerBound >= 1e4 && wires.length <= 36) {
      // A clean branch entrance can require shifting a neighboring lead that was
      // straight and had no crossing of its own in the first layout.
      const chosen = best.chosen
      for (const i of tight ? order : []) {
        const other = order.filter((j) => j !== i)
        const common = wires.map((_, j) => shared(i, j))
        if (!other.some((j) => contactCost(chosen[i], chosen[j], common[j]))) {
          continue
        }
        const alternatives = new Map<number, Path[]>()
        for (const candidate of tracks[i].options) {
          if (candidate.blocked) {
            break
          }
          const blockers: number[] = []
          for (const j of other) {
            if (contactCost(candidate, chosen[j], common[j])) {
              blockers.push(j)
              if (blockers.length > 1) {
                break
              }
            }
          }
          if (blockers.length > 1) {
            continue
          }
          if (blockers.length) {
            const [j] = blockers
            let clear = alternatives.get(j)
            if (!clear) {
              const occupied = other.filter((k) => k !== j).map((k) => ({
                path: chosen[k], common: shared(j, k),
              }))
              clear = tracks[j].options.filter((p) => !p.blocked &&
                occupied.every((o) => !contactCost(p, o.path, o.common)))
              alternatives.set(j, clear)
            }
            const replacement = clear.find((p) => !contactCost(candidate, p, common[j]))
            if (!replacement) {
              continue
            }
            chosen[j] = replacement
          }
          chosen[i] = candidate
          break
        }
      }
      const conflicts = order
        .map((i) => ({
          i,
          cost: order.reduce(
            (sum, j) =>
              j === i ? sum : sum + contactCost(best.chosen[i], best.chosen[j], shared(i, j)),
            0
          ),
        }))
        .filter((item) => item.cost > 0)
        .sort((a, b) => b.cost - a.cost)
      for (const { i } of conflicts.slice(0, 8)) {
        const occupied = order
          .filter((j) => j !== i)
          .map((j) => ({ path: best.chosen[j], common: shared(i, j) }))
        if (!occupied.some(({ path, common }) => contactCost(best.chosen[i], path, common))) {
          continue
        }
        const [a, b] = wires[i]
        const replacement = detour(
          pinPoint(a),
          pinPoint(b),
          boxes.filter((box) => !box.pin || !wires[i].includes(box.pin)),
          occupied,
          height,
          width
        )
        if (replacement) {
          best.chosen[i] = replacement
        }
      }
      for (let round = 0; round < 4; round++) {
        const curStats = countCrossings(best.chosen)
        if (curStats.count === 0) {
          break
        }
        let improved = false
        const pairs: [number, number][] = []
        const adjConflicts = new Map<number, number[]>()
        for (let i = 0; i < best.chosen.length; i++) {
          for (let j = i + 1; j < best.chosen.length; j++) {
            if (contactCost(best.chosen[i], best.chosen[j], shared(i, j)) > 0) {
              pairs.push([i, j])
              adjConflicts.set(i, [...(adjConflicts.get(i) ?? []), j])
              adjConflicts.set(j, [...(adjConflicts.get(j) ?? []), i])
            }
          }
        }
        for (const [i, j] of pairs) {
          for (const seq of [
            [i, j],
            [j, i],
          ]) {
            const nextPaths = tryReroute(seq, best.chosen)
            if (!nextPaths) {
              continue
            }
            const nextStats = countCrossings(nextPaths)
            if (
              nextStats.count < curStats.count ||
              (nextStats.count === curStats.count && nextStats.pathCost < curStats.pathCost)
            ) {
              best.chosen = nextPaths
              improved = true
              break
            }
          }
          if (improved) {
            break
          }
        }
        if (!improved) {
          const hubs = [...adjConflicts.entries()]
            .filter(([, list]) => list.length >= 2 && list.length <= 3)
            .sort((a, b) => b[1].length - a[1].length)
          for (const [hub, neighbors] of hubs) {
            const nextPaths = tryReroute([hub, ...neighbors], best.chosen)
            if (!nextPaths) {
              continue
            }
            const nextStats = countCrossings(nextPaths)
            if (
              nextStats.count < curStats.count ||
              (nextStats.count === curStats.count && nextStats.pathCost < curStats.pathCost)
            ) {
              best.chosen = nextPaths
              improved = true
              break
            }
          }
        }
        if (!improved) {
          break
        }
      }
    }
  }
  return best.chosen
}

function renderRoutes(
  chosen: Path[], shared: (i: number, j: number) => Point[], height: number, width: number
) {
  const gaps = chosen.map((p) => p.segments.map(() => [] as Point[]))
  const bounds = chosen.map(({ points }) => ({
    left: Math.min(...points.map((p) => p.x)), right: Math.max(...points.map((p) => p.x)),
    top: Math.min(...points.map((p) => p.y)), bottom: Math.max(...points.map((p) => p.y)),
  }))
  let crowded = chosen.some((p) => p.blocked)
  for (let i = 0; i < chosen.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = bounds[i], b = bounds[j]
      if (a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top) {
        continue
      }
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
    let arrow: ReturnType<typeof arrowOn> | undefined,
      longest = 0
    function considerSpan(a: Point, b: Point) {
      const span = length(a, b)
      if (span >= 12 && span > longest) {
        longest = span
        arrow = arrowOn(a, b)
      }
    }
    path.segments.forEach(({ a, b }, k) => {
      const dx = Math.sign(b.x - a.x),
        dy = Math.sign(b.y - a.y)
      let last = -Infinity
      let start = a
      for (const p of gaps[i][k].sort((p, q) => length(a, p) - length(a, q))) {
        const at = length(a, p)
        if (at === last) {
          continue
        }
        if (at - last >= 10) {
          const end = { x: p.x - 5 * dx, y: p.y - 5 * dy }
          visible += ' L' + pointAt(end)
          considerSpan(start, end)
        }
        start = { x: p.x + 5 * dx, y: p.y + 5 * dy }
        visible += ' M' + pointAt(start)
        last = at
      }
      visible += ' L' + pointAt(b)
      considerSpan(start, b)
    })
    return { full, visible, points: path.points, lead: physicalLead(path.points, height, width), arrow }
  })
  return { routes, crowded }
}
