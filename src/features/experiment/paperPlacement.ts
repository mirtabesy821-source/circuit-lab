import type { Point } from './board.js'
import type { Piece } from './editorGraph.js'
import type { PrintedLayout } from './printedLayout.js'

type Mark = Point & { group: string }

/** Match printed symbols in reading order within each kind and meter axis. */
export function placePrintedParts(parts: readonly Piece[], image: PrintedLayout) {
  const marks: Mark[] = [
    ...image.meters.map(p => ({ ...p, group: p.axis })),
    ...(image.anchors ?? []).map(p => ({ ...p, group: p.kind })),
  ]
  const source = new Map<string, Point>()
  const groups = new Map<string, Piece[]>()
  for (const p of parts) {
    const key = ['voltmeter', 'ammeter', 'galvanometer'].includes(p.kind)
      ? p.rotation === 270 ? 'vertical' : 'horizontal' : p.kind
    const group = groups.get(key) ?? []
    group.push(p)
    groups.set(key, group)
  }
  if (!image.meters.length || marks.length !== parts.length || parts.length < 3) {
    return
  }
  const sorted = <T extends Point>(points: readonly T[], band: number, axis: 'x' | 'y'): T[] => {
    const rows: T[][] = []
    for (const p of [...points].sort((a, b) => a[axis] - b[axis])) {
      const row = rows.at(-1)
      if (row && p[axis] - row[0][axis] <= band) {
        row.push(p)
      } else {
        rows.push([p])
      }
    }
    const across = axis === 'x' ? 'y' : 'x'
    return rows.flatMap(row => row.sort((a, b) => a[across] - b[across]))
  }
  const span = (values: number[]) => Math.max(...values) - Math.min(...values)
  const xs = marks.map(p => p.x), ys = marks.map(p => p.y)
  const bands = { x: Math.max(2, span(xs) * 0.025), y: Math.max(2, span(ys) * 0.025) }
  const axes = ['y', 'x'] as const
  for (const [key, group] of groups) {
    const ink = marks.filter(p => p.group === key)
    if (ink.length !== group.length) {
      return
    }
    // A coarse model row can merge an inner meter with an outer one. Check both axes
    // before assigning repeated symbols; rows or columns close enough to tie supply no order.
    let matched: Map<string, Mark> | undefined
    for (const axis of axes) {
      const pieces = sorted(group, 24, axis)
      const symbols = sorted(ink, bands[axis], axis)
      const conflict = pieces.some((p, i) => pieces.some((q, j) => j > i && axes.some(a => {
        const grid = p[a] - q[a], paper = symbols[i][a] - symbols[j][a]
        return Math.abs(grid) > 24 && Math.abs(paper) > bands[a] && Math.sign(grid) !== Math.sign(paper)
      })))
      if (conflict) {
        continue
      }
      if (matched && pieces.some((p, i) => matched?.get(p.id) !== symbols[i])) {
        return
      }
      matched = new Map(pieces.map((p, i) => [p.id, symbols[i]]))
    }
    if (!matched) {
      return
    }
    for (const [id, mark] of matched) {
      source.set(id, mark)
    }
  }
  const width = span(xs), height = span(ys) / image.pageAspect
  if (width <= 0 || height <= 0) {
    return
  }
  // Uniform scale preserves the paper aspect ratio. Leave space for the editor's fixed-size symbols.
  let scale = 420 / Math.max(width, height)
  for (let i = 0; i < marks.length; i++) {
    for (const b of marks.slice(i + 1)) {
      const dx = Math.abs(marks[i].x - b.x), dy = Math.abs(marks[i].y - b.y) / image.pageAspect
      if (dx === 0 && dy === 0) {
        return
      }
      scale = Math.max(scale, 1 / Math.max(dx / 110, dy / 106))
    }
  }
  if (scale * Math.max(width, height) > 1800) {
    return
  }
  const left = Math.min(...xs), top = Math.min(...ys)
  const project = (x: number, y: number): Point => ({
    x: Math.round(144 + (x - left) * scale),
    y: Math.round(130 + (y - top) * scale / image.pageAspect),
  })
  const centers = new Map([...source].map(([id, p]) => [id, project(p.x, p.y)]))
  return { centers, source, project }
}
