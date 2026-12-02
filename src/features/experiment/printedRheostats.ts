import type { PrintedCell } from './printedCells.js'

type Side = PrintedCell['positive']
type Point = { x: number; y: number }
type Box = { x: number; y: number; width: number; height: number }
type Raster = { width: number; height: number; data: Uint8ClampedArray }
export type PrintedRheostat = Point & {
  ends: Partial<Record<Side, 'wired' | 'open'>>
  wiperTies: Side[]
  battery: { x: number; y: number; pin: Side | 'wiper'; pole: '+' | '−' }[]
}
export type PrintedFixed = Point & { battery: PrintedRheostat['battery'] }

/** White rectangular interiors locate resistor bodies independently of labels and wire routing. */
export function printedResistors(raster: Raster, regions: Box[], cells: PrintedCell[]) {
  const found: PrintedRheostat[] = []
  const fixed: PrintedFixed[] = []
  for (const area of regions) {
    const { width: w, height: h } = area
    const ink = new Uint8Array(w * h), visited = new Uint8Array(w * h), queue = new Int32Array(w * h)
    const dark = (x: number, y: number) => x >= 0 && x < w && y >= 0 && y < h && ink[y * w + x] === 1
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = ((area.y + y) * raster.width + area.x + x) * 4
        ink[y * w + x] = Number(raster.data[p + 3] > 170 && (raster.data[p] + 2 * raster.data[p + 1] + raster.data[p + 2]) / 4 < 165)
      }
    }
    const bodies: Box[] = []
    const border = (b: Box, dx: number, dy: number) => Math.max(2, Math.min(...[0.22, 0.5, 0.78].map(f => {
      const x = b.x + (dx ? dx < 0 ? 0 : b.width - 1 : Math.round((b.width - 1) * f))
      const y = b.y + (dy ? dy < 0 ? 0 : b.height - 1 : Math.round((b.height - 1) * f))
      let depth = 0
      while (depth < Math.min(b.width, b.height) && dark(x + dx * (depth + 1), y + dy * (depth + 1))) {
        depth++
      }
      return depth
    })))
    const neighbors = (i: number, add: (p: number) => void) => {
      if (i % w) { add(i - 1) }
      if (i % w < w - 1) { add(i + 1) }
      if (i >= w) { add(i - w) }
      if (i < w * (h - 1)) { add(i + w) }
    }
    for (let i = 0; i < ink.length; i++) {
      if (ink[i] || visited[i]) { continue }
      let left = w, right = 0, top = h, bottom = 0, end = 0
      const add = (j: number) => {
        if (!ink[j] && !visited[j]) { visited[j] = 1; queue[end++] = j }
      }
      add(i)
      for (let k = 0; k < end; k++) {
        const j = queue[k], x = j % w, y = Math.floor(j / w)
        left = Math.min(left, x); right = Math.max(right, x)
        top = Math.min(top, y); bottom = Math.max(bottom, y)
        neighbors(j, add)
      }
      const width = right - left + 1, height = bottom - top + 1
      const box = { x: left, y: top, width, height }
      const major = Math.max(width, height), minor = Math.min(width, height)
      if (minor >= 3 && major >= 12 && major <= 150 && major >= minor * 1.65 && major <= minor * 10 &&
          end >= width * height * 0.86 && left > 2 && top > 2 && right < w - 3 && bottom < h - 3 &&
          [left + 1, right - 1].every(x => [top + 1, bottom - 1].every(y => !dark(x, y))) &&
          [-1, 0, 1].some(offset => {
            const cx = Math.round((left + right) / 2), cy = Math.round((top + bottom) / 2)
            return width > height ? dark(left - border(box, -1, 0) - 2, cy + offset) || dark(right + border(box, 1, 0) + 2, cy + offset) :
              dark(cx + offset, top - border(box, 0, -1) - 2) || dark(cx + offset, bottom + border(box, 0, 1) + 2)
          })) {
        bodies.push(box)
      }
    }
    // Retain long, straight ink runs. This follows printed wires around corners but stops at meter rims.
    const wire = new Uint8Array(ink.length)
    for (const horizontal of [true, false]) {
      const span = horizontal ? w : h, lines = horizontal ? h : w
      for (let at = 0; at < lines; at++) {
        let start = 0
        for (let u = 0; u <= span; u++) {
          if (u < span && ink[horizontal ? at * w + u : u * w + at]) { continue }
          if (u - start >= 7) {
            for (let v = start; v < u; v++) { wire[horizontal ? at * w + v : v * w + at] = 1 }
          }
          start = u + 1
        }
      }
    }
    const rim = new Map<Box, Record<Side, number>>()
    for (const b of bodies) {
      // The flood-filled box is the white interior. Remove the entire ink border so its four
      // sides cannot electrically connect the fixed ends and the slider of a thick printed symbol.
      const widths = { left: border(b, -1, 0), right: border(b, 1, 0), top: border(b, 0, -1), bottom: border(b, 0, 1) }
      rim.set(b, widths)
      const left = Math.max(0, b.x - widths.left), right = Math.min(w, b.x + b.width + widths.right)
      const bottom = Math.min(h, b.y + b.height + widths.bottom)
      for (let y = Math.max(0, b.y - widths.top); y < bottom; y++) {
        wire.fill(0, y * w + left, y * w + right)
      }
    }
    const group = new Int32Array(ink.length)
    const extents = new Map<number, { left: number; right: number; top: number; bottom: number }>()
    for (let i = 0; i < wire.length; i++) {
      if (!wire[i] || group[i]) { continue }
      let end = 0
      const bounds = { left: w, right: 0, top: h, bottom: 0 }
      const add = (j: number) => {
        if (wire[j] && !group[j]) {
          group[j] = i + 1; queue[end++] = j
          const x = j % w, y = Math.floor(j / w)
          bounds.left = Math.min(bounds.left, x); bounds.right = Math.max(bounds.right, x)
          bounds.top = Math.min(bounds.top, y); bounds.bottom = Math.max(bounds.bottom, y)
        }
      }
      add(i)
      for (let k = 0; k < end; k++) { neighbors(queue[k], add) }
      extents.set(i + 1, bounds)
    }
    const signal = (x: number, y: number, dx: number, dy: number, distance: number) => {
      for (const offset of [0, -1, 1]) {
        const u = x + distance * dx + offset * dy, v = y + distance * dy + offset * dx
        if (dark(u, v) && group[v * w + u]) { return group[v * w + u] }
      }
      return 0
    }
    const poles = cells.flatMap(cell => {
      const x = Math.round(cell.x * raster.width / 1000) - area.x, y = Math.round(cell.y * raster.height / 1000) - area.y
      if (x < 0 || x >= w || y < 0 || y >= h) { return [] }
      const dx = cell.positive === 'left' ? -1 : Number(cell.positive === 'right')
      const dy = cell.positive === 'top' ? -1 : Number(cell.positive === 'bottom')
      return (['+', '−'] as const).map((pole, i) => {
        const sign = i === 0 ? 1 : -1
        let net = 0
        for (let d = 2; d < 17 && !net; d++) { net = signal(x, y, sign * dx, sign * dy, d) }
        return { x: cell.x, y: cell.y, pole, net }
      })
    })
    for (const b of bodies) {
      const horizontal = b.width > b.height
      const length = horizontal ? b.width : b.height, thick = horizontal ? b.height : b.width
      const point = (u: number, v: number) => ({ x: b.x + (horizontal ? u : v), y: b.y + (horizontal ? v : u) })
      const read = (u: number, v: number) => { const p = point(u, v); return dark(p.x, p.y) }
      const taps: number[] = []
      for (const direction of [-1, 1]) {
        const edge = direction < 0 ? 0 : thick - 1
        const depth = Math.max(5, Math.min(12, Math.round(thick * 0.70)))
        for (let u = Math.ceil(length * 0.16); u < length * 0.84; u++) {
          let k = 1
          for (; k <= depth && read(u, edge + k * direction); k++) { /* contiguous arrow shaft */ }
          if (k <= depth) { continue }
          const q = point(u, edge)
          const net = signal(q.x, q.y, horizontal ? 0 : direction, horizontal ? direction : 0, depth)
          if (net && !taps.includes(net)) { taps.push(net) }
        }
      }
      const center = point(Math.floor(length / 2), Math.floor(thick / 2))
      const position = {
        x: Math.round(1000 * (area.x + center.x) / raster.width),
        y: Math.round(1000 * (area.y + center.y) / raster.height),
      }
      const battery: PrintedRheostat['battery'] = []
      const widths = rim.get(b) as Record<Side, number>
      const recordPole = (pin: Side | 'wiper', net: number) => {
        for (const { x, y, pole, net: other } of poles) {
          if (net && net === other) { battery.push({ x, y, pin, pole }) }
        }
      }
      if (!taps.length) {
        const mid = Math.floor(thick / 2)
        const lead = (end: number) => [-1, 0, 1].some(offset => read(end, mid + offset))
        if (lead(-4) && lead(length + 3) &&
            !fixed.some(p => Math.abs(p.x - position.x) < 4 && Math.abs(p.y - position.y) < 4)) {
          for (const direction of [-1, 1]) {
            const q = point(direction < 0 ? 0 : length - 1, mid)
            const side = horizontal ? (direction < 0 ? 'left' : 'right') : (direction < 0 ? 'top' : 'bottom')
            recordPole(side, signal(q.x, q.y, horizontal ? direction : 0, horizontal ? 0 : direction, Math.max(4, widths[side] + 1)))
          }
          fixed.push({ ...position, battery })
        }
        continue
      }
      if (taps.length !== 1) { continue }
      const result: PrintedRheostat = { ...position, ends: {}, wiperTies: [], battery }
      recordPole('wiper', taps[0])
      for (const direction of [-1, 1]) {
        const side = horizontal ? (direction < 0 ? 'left' : 'right') : (direction < 0 ? 'top' : 'bottom')
        const edge = direction < 0 ? 0 : length - 1, middle = Math.floor(thick / 2)
        const q = point(edge, middle)
        const probe = Math.max(4, widths[side] + 1)
        const net = signal(q.x, q.y, horizontal ? direction : 0, horizontal ? 0 : direction, probe)
        if (net) {
          const bounds = extents.get(net)
          if (bounds && net !== taps[0] && !poles.some(p => p.net === net)) {
            const far = horizontal ? direction > 0 ? bounds.right : bounds.left : direction > 0 ? bounds.bottom : bounds.top
            const depth = Math.abs(far - (horizontal ? q.x : q.y))
            const across = horizontal ? bounds.bottom - bounds.top : bounds.right - bounds.left
            const cap = Math.max(probe, Math.ceil(thick * 0.25))
            const tip = point(edge + direction * depth, middle)
            // An isolated socket is a short, thin stub ending in white paper. A second resistor's
            // edge, a meter rim, an elbow or a junction leaves transverse ink at or before the tip.
            if (depth <= Math.max(10, length * 0.7) && across < cap &&
                tip.x > cap && tip.y > cap && tip.x < w - cap - 1 && tip.y < h - cap - 1 &&
                [-1, 0, 1, 2].every(d => [-cap, cap].every(v => !read(edge + direction * (depth + d), middle + v))) &&
                [1, 2, 3].every(d => [-1, 0, 1].every(v => !read(edge + direction * (depth + d), middle + v)))) {
              result.ends[side] = 'open'
              continue
            }
          }
          result.ends[side] = 'wired'
          if (net === taps[0]) { result.wiperTies.push(side) }
          recordPole(side, net)
        } else if ([probe, probe + 1, probe + 2, probe + 3].every(d => [-1, 0, 1].every(offset => !read(edge + direction * d, middle + offset)))) {
          result.ends[side] = 'open'
        }
      }
      if (Object.values(result.ends).includes('wired') &&
          !found.some(other => Math.abs(result.x - other.x) < 4 && Math.abs(result.y - other.y) < 4)) {
        found.push(result)
      }
    }
  }
  return { rheostats: found, fixed }
}
