import { VIEW_WIDTH, type Point } from './board.js'
import { portsFor, RHEOSTAT_WIPER_Y } from './teachingParts.js'
import { terminals, type Piece, type Wire } from './editorGraph.js'
import { captionBounds, planPartCaptions } from './partCaption.js'

type Segment = { a: Point; b: Point }
type Box = { left: number; right: number; top: number; bottom: number; pin?: string }
type Path = { points: Point[]; segments: Segment[]; cost: number; blocked: boolean }
type Track = { wire: Wire; options: Path[] }
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y
const length = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
const between = (n: number, a: number, b: number) => n >= Math.min(a, b) && n <= Math.max(a, b)
const pointAt = (p: Point) => p.x + ' ' + p.y

function arrowOn(a: Point, b: Point) {
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
  }
}

// Trim each corner and bow the free span. Both ends stay anchored to the original terminals.
function physicalLead(points: Point[], height: number, width: number) {
  let d = 'M' + pointAt(points[0]),
    longest = 0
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
    const slack = Math.min(12, span * 0.15)
    const dx = p.x === q.x ? (p.x > width / 2 ? -slack : slack) : 0
    const dy = p.y === q.y ? (p.y > height - 20 ? -slack : slack) : 0
    if (i > 1) {
      d += ' Q' + pointAt(p) + ' ' + pointAt(a)
    }
    d += ' Q' + pointAt({ x: center.x + dx, y: center.y + dy }) + ' ' + pointAt(b)
    if (span > longest && span >= 12) {
      longest = span
      arrow = { ...center, x: center.x + dx / 2, y: center.y + dy / 2 }
    }
  }
  return { d, arrow }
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
function optionsFor(start: Point, end: Point, wire: Wire, boxes: Box[], height: number, width: number): Path[] {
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
  const xTracks = new Set([4, width - 4, start.x, end.x, (start.x + end.x) / 2])
  const yTracks = new Set([32, height - 5, start.y, end.y, (start.y + end.y) / 2])
  for (const b of obstacles) {
    if (b.pin) {
      continue
    }
    xTracks.add(Math.max(3, b.left - 7))
    xTracks.add(Math.min(width - 3, b.right + 7))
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

// Search the remaining free corridors when the fixed candidate shapes cannot avoid another wire.
function detour(
  start: Point,
  end: Point,
  boxes: Box[],
  occupied: { path: Path; common: Point[] }[],
  height: number,
  width: number
): Path | undefined {
  const xs = new Set([3, width - 3, start.x, end.x])
  const ys = new Set([30, height - 3, start.y, end.y])
  function tracks(x: number, y: number) {
    for (const offset of [-7, 7]) {
      xs.add(Math.max(3, Math.min(width - 3, x + offset)))
      ys.add(Math.max(30, Math.min(height - 3, y + offset)))
    }
  }
  for (const b of boxes) {
    tracks(b.left, b.top)
    tracks(b.right, b.bottom)
  }
  for (const { path } of occupied) {
    for (const p of path.points) {
      tracks(p.x, p.y)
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
  const frontier = new Map<number, number>([
    [2 * origin, 0],
    [2 * origin + 1, 0],
  ])
  cost[2 * origin] = 0
  cost[2 * origin + 1] = 0
  // Bound interactive routing work on crowded, user-drawn boards. Residual crossings retain gaps.
  for (let expanded = 0; frontier.size && expanded < 2400; expanded++) {
    let state = -1,
      priority = Infinity
    for (const [id, score] of frontier) {
      if (score < priority) {
        state = id
        priority = score
      }
    }
    frontier.delete(state)
    const i = Math.floor(state / 2),
      a = point(i)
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
      return {
        points,
        segments: points.slice(1).map((b, k) => ({ a: points[k], b })),
        cost: cost[state],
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
      const g = cost[state] + length(a, b) + (state % 2 === axis ? 0 : 14)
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
      frontier.set(next, g + length(b, end))
    }
  }
  return undefined
}

export function routeCircuit(
  parts: Piece[],
  wires: Wire[],
  height: number,
  width = VIEW_WIDTH,
  options?: { fast?: boolean }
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
      boxes.push({ left: x - 3, right: x + 3, top: y - 3, bottom: y + 3, pin })
    }
    if (!options?.fast && p.kind !== 'junction') {
      const top = p.kind === 'rheostat' ? p.y + RHEOSTAT_WIPER_Y : p.y - 30
      boxes.push({ left: p.x - 34, right: p.x + 34, top, bottom: p.y + 24 })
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
  if (options?.fast) {
    const routes = wires.map(([fromPin, toPin]) => {
      const a = pinPoint(fromPin),
        b = pinPoint(toPin)
      const points = a.x === b.x || a.y === b.y ? [a, b] : [a, { x: a.x, y: b.y }, b]
      const full = 'M' + points.map(pointAt).join(' L')
      let arrow: ReturnType<typeof arrowOn> | undefined,
        longest = 0
      for (let i = 1; i < points.length; i++) {
        const span = length(points[i - 1], points[i])
        if (span >= 12 && span > longest) {
          longest = span
          arrow = arrowOn(points[i - 1], points[i])
        }
      }
      return {
        points,
        full,
        visible: full,
        lead: physicalLead(points, height, width),
        arrow,
      }
    })
    return { pins, routes, crowded: false, labels, measurement }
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
  const tracks: Track[] = wires.map((wire) => ({
    wire,
    options: optionsFor(pinPoint(wire[0]), pinPoint(wire[1]), wire, boxes, height, width),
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
    // Re-route a conflicted wire against the other wires' actual positions.
    if (best.total - lowerBound >= 1e4 && wires.length <= 32) {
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
      for (const { i } of conflicts.slice(0, 6)) {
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
    }
  }
  const chosen = best.chosen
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
  return { pins, routes, crowded, labels, measurement }
}
