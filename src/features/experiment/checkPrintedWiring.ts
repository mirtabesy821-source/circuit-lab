import type { CircuitGraph } from './editorGraph.js'
import { wireNodeGroups } from './inspectCircuit.js'
import { visualPartRows } from './uploadedCircuits.js'
import { routeCircuit } from './wireRoute.js'

type Raster = { width: number; height: number; data: Uint8ClampedArray }
type Box = { x: number; y: number; w: number; h: number; area: number }
type Dot = { x: number; y: number }
type Lamp = Dot & { r: number }
type Line = { h: boolean; at: number; lo: number; hi: number; thickness: number }
type PrintedSymbol = Dot & {
  kind: 'lamp' | 'cell' | 'switch'
  flipped: boolean
  left: number
  right: number
  bounds: [number, number, number, number]
  plates?: number[]
}
type Mask = { ink: Uint8Array; rgba: Uint8ClampedArray; w: number; h: number }

// Visually separate marks (including the X inside a lamp) and thin runs of wire.
function islands(bits: Uint8Array, w: number, stack: Int32Array, visit: (b: Box) => void) {
  const n = bits.length
  for (let seed = 0; seed < n; seed++) {
    if (!bits[seed]) {
      continue
    }
    let count = 1,
      minX = w,
      maxX = 0,
      minY = n,
      maxY = 0,
      area = 0
    stack[0] = seed
    bits[seed] = 0
    while (count) {
      const p = stack[--count],
        x = p % w,
        y = (p - x) / w
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
      area++
      for (let row = Math.max(0, p - x - w); row <= Math.min(n - w, p - x + w); row += w) {
        for (let q = row + Math.max(0, x - 1), end = row + Math.min(w - 1, x + 1); q <= end; q++) {
          if (bits[q]) {
            bits[q] = 0
            stack[count++] = q
          }
        }
      }
    }
    visit({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, area })
  }
}

const angles = Array.from({ length: 48 }, (_, i) => [
  Math.cos((i * Math.PI) / 24),
  Math.sin((i * Math.PI) / 24),
])

function inkAt(m: Mask, x: number, y: number) {
  x = Math.round(x)
  y = Math.round(y)
  return x >= 0 && x < m.w && y >= 0 && y < m.h && m.ink[y * m.w + x] === 1
}

function ring(m: Mask, x: number, y: number, r: number, tolerance = 1) {
  let hits = 0
  for (const [dx, dy] of angles) {
    const u = x + r * dx,
      v = y + r * dy
    if (
      inkAt(m, u, v) ||
      inkAt(m, u - tolerance * dx, v - tolerance * dy) ||
      inkAt(m, u + tolerance * dx, v + tolerance * dy)
    ) {
      hits++
    }
  }
  return hits / angles.length
}

function findLamps(m: Mask, stack: Int32Array) {
  const lamps: Lamp[] = []
  islands(m.ink.slice(), m.w, stack, (b) => {
    if (
      b.w < 8 ||
      b.w > 96 ||
      Math.abs(b.w - b.h) > 0.18 * b.w ||
      b.area < 0.08 * b.w * b.h ||
      b.area > 0.44 * b.w * b.h
    ) {
      return
    }
    let dark = 0,
      diagonal = 0,
      rising = 0,
      falling = 0
    for (let i = 0; i < b.w; i++) {
      for (let j = 0; j < b.h; j++) {
        if (!m.ink[(b.y + j) * m.w + b.x + i]) {
          continue
        }
        dark++
        const u = i / (b.w - 1),
          v = j / (b.h - 1)
        if (Math.min(Math.abs(u - v), Math.abs(u + v - 1)) < 0.13) {
          diagonal++
        }
        if (Math.abs(u - 0.5) > 0.18) {
          if (Math.abs(u - v) < 0.13) {
            falling++
          }
          if (Math.abs(u + v - 1) < 0.13) {
            rising++
          }
        }
      }
    }
    if (diagonal < dark * 0.95 || Math.min(rising, falling) < 0.18 * dark) {
      return
    }
    const x = b.x + (b.w - 1) / 2,
      y = b.y + (b.h - 1) / 2
    let best = 0.91,
      radius = 0
    for (let r = b.w * 0.75; r <= b.w * 1.13; r += 0.5) {
      const score = ring(m, x, y, r)
      if (score > best) {
        best = score
        radius = r
      }
    }
    if (radius) {
      lamps.push({ x, y, r: radius })
    }
  })
  return lamps
}

function findLines(m: Mask, radius: number, stack: Int32Array) {
  const lines: Line[] = []
  const minLength = Math.max(7, Math.round(radius * 0.92)),
    gap = Math.max(1, Math.round(radius * 0.07))
  for (const horizontal of [true, false]) {
    const runs = new Uint8Array(m.ink.length)
    const count = horizontal ? m.h : m.w,
      length = horizontal ? m.w : m.h
    const step = horizontal ? 1 : m.w
    for (let y = 0; y < count; y++) {
      const origin = horizontal ? y * m.w : y
      let start = -1,
        last = -1
      for (let x = 0; x <= length + gap; x++) {
        if (x < length && m.ink[origin + x * step]) {
          if (start < 0) {
            start = x
          }
          last = x
        } else if (start >= 0 && x - last > gap) {
          if (last - start + 1 >= minLength) {
            for (let i = start; i <= last; i++) {
              runs[origin + i * step] = 1
            }
          }
          start = -1
        }
      }
    }
    islands(runs, m.w, stack, (b) => {
      const thickness = horizontal ? b.h : b.w
      if (thickness > Math.max(4, 0.29 * radius)) {
        return
      }
      const lo = horizontal ? b.x : b.y
      lines.push({
        h: horizontal,
        lo,
        hi: lo + (horizontal ? b.w : b.h) - 1,
        at: (horizontal ? b.y : b.x) + (thickness - 1) / 2,
        thickness,
      })
    })
  }
  return lines
}

function findSymbols(m: Mask, lamps: Lamp[], lines: Line[], r: number): PrintedSymbol[] | undefined {
  const tolerance = Math.max(2.5, r * 0.2)
  const horizontal = lines.flatMap((line, i) => (line.h ? [i] : []))
  const pins = (x: number, y: number, left: boolean) =>
    horizontal.filter((i) => {
      const s = lines[i]
      return Math.abs(s.at - y) <= tolerance && Math.abs((left ? s.hi : s.lo) - x) <= tolerance
    })
  const parts: PrintedSymbol[] = []
  for (const { x, y, r: radius } of lamps) {
    const left = pins(x - radius, y, true),
      right = pins(x + radius, y, false)
    if (left.length !== 1 || right.length !== 1) {
      return
    }
    parts.push({
      x,
      y,
      kind: 'lamp',
      flipped: false,
      left: left[0],
      right: right[0],
      bounds: [x - radius, y - radius, x + radius, y + radius],
    })
  }
  const plates = lines.flatMap((s, i) =>
    !s.h && s.hi - s.lo >= 0.9 * r && s.hi - s.lo <= 3 * r ? [i] : []
  )
  for (const i of plates) {
    for (const j of plates) {
      const a = lines[i],
        b = lines[j],
        delta = b.at - a.at
      const heightA = a.hi - a.lo,
        heightB = b.hi - b.lo
      const ya = (a.lo + a.hi) / 2,
        yb = (b.lo + b.hi) / 2
      if (
        delta < 0.27 * r ||
        delta > 1.15 * r ||
        Math.abs(ya - yb) > tolerance ||
        Math.max(heightA, heightB) < 1.22 * Math.min(heightA, heightB)
      ) {
        continue
      }
      const left = pins(a.at, ya, true),
        right = pins(b.at, yb, false)
      if (left.length !== 1 || right.length !== 1) {
        continue
      }
      parts.push({
        kind: 'cell',
        x: (a.at + b.at) / 2,
        y: (ya + yb) / 2,
        flipped: heightB > heightA,
        left: left[0],
        right: right[0],
        plates: [i, j],
        bounds: [a.at, Math.min(a.lo, b.lo), b.at, Math.max(a.hi, b.hi)],
      })
    }
  }
  for (const left of horizontal) {
    for (const right of horizontal) {
      const a = lines[left],
        b = lines[right],
        gap = b.lo - a.hi
      if (gap < 0.8 * r || gap > 3.6 * r || Math.abs(a.at - b.at) > tolerance) {
        continue
      }
      for (const hingeRight of [false, true]) {
        const direction = hingeRight ? -1 : 1
        const edge = hingeRight ? b.lo : a.hi,
          opposite = hingeRight ? a.hi : b.lo
        const leadY = hingeRight ? b.at : a.at
        let found = false
        for (let rad = Math.max(3, Math.floor(r * 0.2)); rad <= r * 0.52 && !found; rad++) {
          for (let offset = -2; offset <= 2 && !found; offset++) {
            const cx = edge + direction * rad,
              cy = leadY + offset
            if (inkAt(m, cx, cy) || ring(m, cx, cy, rad) < 0.9) {
              continue
            }
            for (let rise = 0.38 * r; rise <= 1.55 * r; rise++) {
              let matches = 0
              for (let i = 0; i < 18; i++) {
                const t = 0.34 + i * 0.036
                const x = cx + (opposite - cx) * t,
                  y = cy - rise * t
                if (inkAt(m, x, y) || inkAt(m, x, y - 1) || inkAt(m, x, y + 1)) {
                  matches++
                }
              }
              if (matches < 17) {
                continue
              }
              parts.push({
                kind: 'switch',
                x: (opposite + cx) / 2,
                y: leadY,
                flipped: hingeRight,
                left,
                right,
                bounds: [a.hi, cy - rise, b.lo, cy + rad],
              })
              found = true
              break
            }
          }
        }
      }
    }
  }
  return parts
}

function unions(n: number) {
  const parent = Array.from({ length: n }, (_, i) => i)
  function root(i: number): number {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  return {
    root,
    join(a: number, b: number) {
      parent[root(a)] = root(b)
    },
  }
}

type Contact = Dot & { h: number; v: number; ambiguous: boolean }
type ReadPart = { id: string; kind: string; flipped?: boolean; rotation?: number; closed?: boolean }
type Reading = { rows: string[][]; components?: ReadPart[]; nets: string[][]; openSwitches: string[] }
export type PrintedPhotoDraft = {
  rows: { id: string; kind: 'cell' | 'switch' | 'lamp'; aSide?: 'left' | 'right' }[][]
  nets: string[][]
  openSwitches: string[]
  bridges: { row: number; pin: string; side: 'above' | 'below'; heightRatio?: number }[]
  rowGapRatio?: number
}
export type PhotoDrawingCheck = {
  landmarks: string
  draft: PrintedPhotoDraft
  verify(graph: CircuitGraph): void
  reviewRejectedReading(reading: Reading): string[]
}

function traceDiagram(
  m: Mask,
  parts: PrintedSymbol[],
  allLines: Line[],
  r: number,
  stack: Int32Array
): PhotoDrawingCheck | undefined {
  const insideSymbols = new Set(parts.flatMap((p) => p.plates ?? []))
  const tolerance = Math.max(2.5, 0.16 * r)
  for (const p of parts) {
    const [x, y, u, v] = p.bounds
    allLines.forEach((s, i) => {
      if (i === p.left || i === p.right) {
        return
      }
      const inside = s.h
        ? s.at >= y - tolerance &&
          s.at <= v + tolerance &&
          s.lo >= x - tolerance &&
          s.hi <= u + tolerance
        : s.at >= x - tolerance &&
          s.at <= u + tolerance &&
          s.lo >= y - tolerance &&
          s.hi <= v + tolerance
      if (inside) {
        insideSymbols.add(i)
      }
    })
  }
  const conductors = allLines.flatMap((_, i) => (insideSymbols.has(i) ? [] : [i]))
  const horizontal = conductors.filter((i) => allLines[i].h),
    vertical = conductors.filter((i) => !allLines[i].h)
  const nets = unions(allLines.length),
    circuit = unions(allLines.length)
  const contacts: Contact[] = []
  for (const h of horizontal) {
    for (const v of vertical) {
      const a = allLines[h],
        b = allLines[v],
        x = b.at,
        y = a.at
      if (
        x < a.lo - tolerance ||
        x > a.hi + tolerance ||
        y < b.lo - tolerance ||
        y > b.hi + tolerance
      ) {
        continue
      }
      // A rectangular resistor outline can look like a closed loop of bare wires.
      // A wire-only cycle or a four-way crossing requires an independent reading.
      const ambiguous =
        nets.root(h) === nets.root(v) ||
        (x > a.lo + tolerance &&
          x < a.hi - tolerance &&
          y > b.lo + tolerance &&
          y < b.hi - tolerance)
      contacts.push({ h, v, x, y, ambiguous })
      nets.join(h, v)
      circuit.join(h, v)
    }
  }
  for (const p of parts) {
    circuit.join(p.left, p.right)
  }
  const root = circuit.root(parts[0].left)
  const members = parts.filter((p) => circuit.root(p.left) === root)
  if (
    members.length !== parts.length ||
    members.filter((p) => p.kind === 'cell').length !== 1 ||
    !members.some((p) => p.kind === 'switch') ||
    members.length > 24
  ) {
    return
  }
  const lines = conductors.filter((i) => circuit.root(i) === root)
  const linked = contacts.filter((c) => circuit.root(c.h) === root)
  if (linked.some((c) => c.ambiguous) || members.length + linked.length > 80) {
    return
  }

  // A second network with long horizontal and vertical strokes could be another diagram.
  const other = new Map<number, { h: number; v: number; contacts: number }>()
  for (const i of conductors) {
    const owner = circuit.root(i),
      line = allLines[i]
    if (owner === root || line.hi - line.lo < 2 * r) {
      continue
    }
    const count = other.get(owner) ?? { h: 0, v: 0, contacts: 0 }
    if (line.h) {
      count.h++
    } else {
      count.v++
    }
    other.set(owner, count)
  }
  for (const c of contacts) {
    const count = other.get(circuit.root(c.h))
    if (count) {
      count.contacts++
    }
  }
  if ([...other.values()].some((count) => count.h && count.v && count.contacts >= 2)) {
    return
  }

  const anchors = allLines.map((): number[] => [])
  for (const part of members) {
    anchors[part.left].push(allLines[part.left].hi)
    anchors[part.right].push(allLines[part.right].lo)
  }
  for (const c of linked) {
    anchors[c.h].push(c.x)
    anchors[c.v].push(c.y)
  }
  for (const i of lines) {
    const points = anchors[i]
    points.sort((a, b) => a - b)
    const wire = allLines[i]
    const cap = tolerance + wire.thickness / 2
    if (
      points.length < 2 ||
      Math.abs(points[0] - wire.lo) > cap ||
      Math.abs(points[points.length - 1] - wire.hi) > cap ||
      points.some((p, j) => j > 0 && p - points[j - 1] <= tolerance)
    ) {
      return
    }
  }

  // Every ink stroke adjoining a traced lead must belong to a known symbol or wire.
  // This catches attached unknown symbols even when the axial stroke detector missed them.
  const drawn = new Uint8Array(m.ink.length),
    pad = Math.max(2, Math.ceil(0.14 * r))
  const mark = (x: number, y: number, u: number, v: number) => {
    const lo = Math.max(0, Math.floor(x - pad)),
      hi = Math.min(m.w, Math.ceil(u + pad) + 1)
    for (
      let row = Math.max(0, Math.floor(y - pad));
      row < Math.min(m.h, Math.ceil(v + pad) + 1);
      row++
    ) {
      drawn.fill(1, row * m.w + lo, row * m.w + hi)
    }
  }
  for (const p of members) {
    mark(...p.bounds)
  }
  for (const i of lines) {
    const s = allLines[i],
      half = s.thickness / 2
    if (s.h) {
      mark(s.lo, s.at - half, s.hi, s.at + half)
    } else {
      mark(s.at - half, s.lo, s.at + half, s.hi)
    }
  }
  const leftover = m.ink.slice()
  for (let i = 0; i < leftover.length; i++) {
    if (!drawn[i]) {
      continue
    }
    const p = i * 4,
      red = m.rgba[p],
      green = m.rgba[p + 1],
      blue = m.rgba[p + 2]
    // A colored wire or annotation over a black circuit is outside the monochrome model.
    if (m.rgba[p + 3] > 180 && Math.max(red, green, blue) - Math.min(red, green, blue) > 55) {
      return
    }
    leftover[i] = 0
  }
  let stray = false
  islands(leftover, m.w, stack, (b) => {
    if (stray || b.area < Math.max(8, 0.6 * r)) {
      return
    }
    // A box may contain diagonal text near the diagram. Only pixels adjacent to both
    // the traced area and the remaining stroke are evidence that it touches the lead.
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        const i = y * m.w + x
        if (!m.ink[i] || drawn[i]) {
          continue
        }
        if (
          (x > 0 && drawn[i - 1]) ||
          (x + 1 < m.w && drawn[i + 1]) ||
          (y > 0 && drawn[i - m.w]) ||
          (y + 1 < m.h && drawn[i + m.w])
        ) {
          stray = true
          return
        }
      }
    }
  })
  if (stray) {
    return
  }
  const rows: PrintedSymbol[][] = []
  for (const part of [...members].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1)
    if (row && part.y - row[0].y < 0.45 * r) {
      row.push(part)
    } else {
      rows.push([part])
    }
  }
  rows.forEach((row) => row.sort((a, b) => a.x - b.x))

  function findings(aiRows: (ReadPart | undefined)[][], groups: Map<string, string>, graph?: CircuitGraph) {
    if (aiRows.length !== rows.length || rows.some((row, i) => row.length !== aiRows[i].length)) {
      return ['元件行列与纸面不符。请按原图从上到下、从左到右核对每行元件']
    }
    const terminals: { label: string; source: number; candidate: string | undefined }[] = []
    const issues: string[] = []
    for (const [i, row] of rows.entries()) {
      for (const [j, symbol] of row.entries()) {
        const ai = aiRows[i][j]
        if (ai?.kind !== symbol.kind || (ai.rotation ?? 0) !== 0) {
          issues.push(`请重看第 ${i + 1} 排第 ${j + 1} 个元件的类型和放置方向`)
          continue
        }
        if (symbol.kind !== 'lamp' && Boolean(ai.flipped) !== symbol.flipped) {
          issues.push(
            ai.id +
              (symbol.kind === 'cell' ? ' 长极板' : ' 刀片支点') +
              '在' +
              (symbol.flipped ? '右侧' : '左侧')
          )
        }
        if (symbol.kind === 'switch' && ai.closed) {
          issues.push(ai.id + ' 的刀片有可见间隙，应保留断开初态')
        }
        for (const [k, line] of [symbol.left, symbol.right].entries()) {
          const left = k === 0
          const pin = ai.id + (left !== Boolean(ai.flipped) ? '.a' : '.b')
          terminals.push({ label: ai.id + (left ? ' 左端' : ' 右端'), source: nets.root(line), candidate: groups.get(pin) })
        }
      }
    }
    const split = new Map<number, string>()
    const merged = new Map<string, string>()
    const affected = new Set<number>()
    terminals.forEach((a, i) => {
      for (const b of terminals.slice(i + 1)) {
        const paper = a.source === b.source
        const connected = a.candidate !== undefined && a.candidate === b.candidate
        if (paper === connected) {
          continue
        }
        affected.add(a.source)
        affected.add(b.source)
        if (paper && !split.has(a.source)) {
          split.set(a.source, a.label + ' 与 ' + b.label + ' 的连续导线漏录')
        }
        if (a.candidate !== undefined && connected && !merged.has(a.candidate)) {
          merged.set(a.candidate, a.label + ' 与 ' + b.label + ' 之间多录了直连')
        }
      }
    })
    const feedback = [...issues.slice(0, 4), ...[...split.values()].slice(0, 3), ...[...merged.values()].slice(0, 2)]
    // Compare visible horizontal jumpers crossing a lamp's column, including which side they use.
    const lampRows = rows.filter((row) => row.some((part) => part.kind === 'lamp'))
    if (lampRows.length === 1) {
      const row = lampRows[0]
      const rowIndex = rows.indexOf(row)
      const routes = graph && routeCircuit(
        graph.parts,
        graph.wires,
        Math.max(320, ...graph.parts.map((p) => p.y + 70)),
        Math.max(540, ...graph.parts.map((p) => p.x + 90))
      ).routes
      const bridgeIssues = new Map<string, string>()
      for (const line of lines) {
        const stroke = allLines[line]
        if (!stroke.h || rows.some((parts) => Math.abs(stroke.at - parts[0].y) <= r)) {
          continue
        }
        const source = nets.root(line)
        const onNet = terminals.find((pin) => pin.source === source)
        if (!onNet) {
          continue
        }
        for (const [j, lamp] of row.entries()) {
          if (lamp.kind !== 'lamp' || lamp.x - r < stroke.lo || lamp.x + r > stroke.hi) {
            continue
          }
          const ai = aiRows[rowIndex][j]
          if (ai?.kind !== 'lamp' || (ai.rotation ?? 0) !== 0) {
            continue
          }
          const above = stroke.at < lamp.y
          const key = source + '/' + above
          if (bridgeIssues.has(key)) {
            continue
          }
          const where = `经过 ${ai.id} ${above ? '上方' : '下方'}的跨线`
          // A split or merged node has no single matching route yet. Point out its visible stroke
          // without attributing a rendered wire to the wrong net.
          const part = graph?.parts.find((p) => p.id === ai.id)
          if (!graph || !routes || !part || affected.has(source)) {
            bridgeIssues.set(key, `沿${where}核对两端转角及接入点`)
            continue
          }
          const matched = routes.some(
            (path, i) =>
              groups.get(graph.wires[i][0]) === onNet.candidate &&
              path.points.some((end, k) => {
                const start = path.points[k - 1]
                return (
                  start &&
                  start.y === end.y &&
                  (above ? end.y < part.y - 12 : end.y > part.y + 12) &&
                  Math.min(start.x, end.x) <= part.x &&
                  Math.max(start.x, end.x) >= part.x
                )
              })
          )
          if (!matched) {
            bridgeIssues.set(key, `核对${where}，检查它实际接入的节点与 bridges.side`)
          }
        }
      }
      feedback.push(...[...bridgeIssues.values()].slice(0, 3))
    }
    return feedback
  }
  function verify(graph: CircuitGraph) {
    const issues = findings(visualPartRows(graph), wireNodeGroups(graph), graph)
    if (issues.length) {
      throw new Error(
        '请对照原照片重读，不要套用等效图：' +
          issues.join('；') +
          '。沿各跨线核定两端，用实际行序、nets、openSwitches 与 bridges 重新提交。'
      )
    }
  }
  function reviewRejectedReading(reading: Reading) {
    if (!reading.components) {
      return []
    }
    const parts = new Map(reading.components.map(p => [p.id, { ...p, closed: !reading.openSwitches.includes(p.id) }]))
    const modelRows = reading.rows.map(ids => ids.map(id => parts.get(id)))
    const groups = new Map(reading.nets.flatMap(net => net.map(pin => [pin, net[0]] as const)))
    return findings(modelRows, groups)
  }
  let switchCount = 0
  let lampCount = 0
  const totalSwitches = rows.flat().filter((p) => p.kind === 'switch').length
  const partIds = new Map<typeof parts[number], string>()
  const draftRows = rows.map((row) =>
    row.map((part) => {
      const id =
        part.kind === 'cell'
          ? 'E'
          : part.kind === 'switch'
            ? totalSwitches === 1
              ? 'S'
              : `S${++switchCount}`
            : `L${++lampCount}`
      partIds.set(part, id)
      return {
        id,
        kind: part.kind,
        ...(part.kind !== 'lamp'
          ? { aSide: (part.flipped ? 'right' : 'left') as 'left' | 'right' }
          : {}),
      }
    })
  )
  const netGroups = new Map<number, string[]>()
  const rowPins = rows.map((row) => {
    const list: { source: number; pin: string }[] = []
    for (const part of row) {
      const id = partIds.get(part) ?? ''
      for (const [suffix, line] of [
        ['.left', part.left],
        ['.right', part.right],
      ] as const) {
        const source = nets.root(line)
        const pin = id + suffix
        list.push({ source, pin })
        const group = netGroups.get(source)
        if (group) {
          group.push(pin)
        } else {
          netGroups.set(source, [pin])
        }
      }
    }
    return list
  })
  const draftNets = [...netGroups.values()].filter((group) => group.length >= 2)
  const draftOpenSwitches = rows
    .flat()
    .filter((p) => p.kind === 'switch')
    .map((p) => partIds.get(p) ?? '')

  let minX = Infinity
  let maxX = -Infinity
  for (const i of lines) {
    const s = allLines[i]
    if (s.h) {
      minX = Math.min(minX, s.lo)
      maxX = Math.max(maxX, s.hi)
    } else {
      minX = Math.min(minX, s.at)
      maxX = Math.max(maxX, s.at)
    }
  }
  const frameWidth = maxX - minX >= 2 * r ? maxX - minX : undefined

  const landmarks = rows.flatMap((row, i) =>
    row.flatMap((part, j) => {
      const side = part.flipped ? '右' : '左'
      if (part.kind === 'cell') {
        return [`第${i + 1}排(row:${i})第${j + 1}个元件长极板在${side}`]
      }
      if (part.kind === 'switch') {
        return [`第${i + 1}排(row:${i})第${j + 1}个元件刀片断开，支点在${side}`]
      }
      return []
    })
  )

  let rowGapRatio: number | undefined
  if (rows.length === 2 && frameWidth !== undefined) {
    const rawRatio = (rows[1][0].y - rows[0][0].y) / frameWidth
    if (rawRatio >= 0.2 && rawRatio <= 1.2) {
      rowGapRatio = Number(rawRatio.toFixed(2))
      landmarks.push(`两排中心线间距约为整图宽度的 ${rowGapRatio.toFixed(2)} 倍，请对照原照片确认`)
    }
  }

  const draftBridges: PrintedPhotoDraft['bridges'] = []
  for (const [rowIndex, row] of rows.entries()) {
    if (!row.some((p) => p.kind === 'lamp')) {
      continue
    }
    for (const above of [true, false]) {
      const crossings = lines
        .map((i) => allLines[i])
        .filter(
          (line) =>
            line.h &&
            (line.at < row[0].y) === above &&
            !rows.some((other) => Math.abs(line.at - other[0].y) <= r) &&
            row.some((p) => p.kind === 'lamp' && p.x - r > line.lo && p.x + r < line.hi)
        )
      if (!crossings.length) {
        continue
      }
      const byNet = new Map<number, Line[]>()
      for (const stroke of crossings) {
        const lineIdx = allLines.indexOf(stroke)
        const source = nets.root(lineIdx)
        const list = byNet.get(source)
        if (list) {
          list.push(stroke)
        } else {
          byNet.set(source, [stroke])
        }
      }
      const side = above ? 'above' : 'below'
      let sideHeightHint = ''
      for (const [source, netStrokes] of byNet) {
        const group = netGroups.get(source)
        if (!group || group.length < 2) {
          continue
        }
        const pin = rowPins[rowIndex].find((entry) => entry.source === source)?.pin ?? group[0]
        let heightRatio: number | undefined
        if (netStrokes.length === 1 && frameWidth !== undefined) {
          const rawH = Math.abs(netStrokes[0].at - row[0].y) / frameWidth
          if (rawH >= 0.06 && rawH <= 0.45) {
            heightRatio = Number(rawH.toFixed(2))
          }
        }
        draftBridges.push({
          row: rowIndex,
          pin,
          side,
          ...(heightRatio !== undefined && { heightRatio }),
        })
        if (crossings.length === 1 && heightRatio !== undefined) {
          sideHeightHint = `，距灯泡中心线约为整图宽度的 ${heightRatio.toFixed(2)} 倍`
        }
      }
      landmarks.push(
        `灯泡排(row:${rowIndex})${above ? '上方' : '下方'}有跨过灯泡的长横线${sideHeightHint}，请从原图核对两端接点`
      )
    }
  }

  const draft: PrintedPhotoDraft = {
    rows: draftRows,
    nets: draftNets,
    openSwitches: draftOpenSwitches,
    bridges: draftBridges,
    ...(rowGapRatio !== undefined && { rowGapRatio }),
  }
  return { verify, reviewRejectedReading, landmarks: landmarks.join('。'), draft }
}

/** Recognize a single, axis-aligned printed schematic made of crossed-circle lamps,
 * one polarized cell and open knife switches. Ambiguous or incomplete ink needs vision. */
export function checkPrintedWiring({
  width: w,
  height: h,
  data,
}: Raster): PhotoDrawingCheck | undefined {
  if (
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    w < 64 ||
    h < 64 ||
    w * h > 3_300_000 ||
    data.length !== 4 * w * h
  ) {
    return
  }
  const ink = new Uint8Array(w * h)
  for (let i = 0; i < ink.length; i++) {
    const p = i * 4,
      red = data[p],
      green = data[p + 1],
      blue = data[p + 2]
    ink[i] = Number(
      data[p + 3] > 180 &&
        Math.max(red, green, blue) < 155 &&
        Math.max(red, green, blue) - Math.min(red, green, blue) < 48
    )
  }
  const m = { ink, rgba: data, w, h },
    stack = new Int32Array(ink.length)
  const lamps = findLamps(m, stack)
  if (!lamps.length || lamps.length > 20) {
    return
  }
  const radii = lamps.map((p) => p.r).sort((a, b) => a - b),
    r = radii[Math.floor(radii.length / 2)]
  if (radii[0] < 0.78 * r || radii[radii.length - 1] > 1.25 * r) {
    return
  }
  const lines = findLines(m, r, stack)
  if (lines.length > 700) {
    return
  }
  const parts = findSymbols(m, lamps, lines, r)
  return parts && traceDiagram(m, parts, lines, r, stack)
}
