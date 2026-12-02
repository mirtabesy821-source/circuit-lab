import { cropInk, type PhotoRegion } from './printedParallelMeter.js'

type Ink = NonNullable<ReturnType<typeof cropInk>>
type Raster = Parameters<typeof cropInk>[0]
type Stroke = { at: number; from: number; to: number }
type Axis = 'horizontal' | 'vertical'
export type PrintedLayout = {
  pageAspect: number
  horizontal: Stroke[]
  vertical: Stroke[]
  meters: { x: number; y: number; axis: Axis }[]
  anchors?: { x: number; y: number; kind: 'cell' | 'switch' | 'resistor' | 'rheostat' }[]
}

function strokes(mask: Ink, horizontal: boolean): Stroke[] {
  const lines = horizontal ? mask.height : mask.width
  const length = horizontal ? mask.width : mask.height
  const minimum = Math.max(8, Math.round(Math.max(lines, length) * 0.045))
  const groups: (Stroke & { first: number; last: number })[] = []
  for (let at = 0; at < lines; at++) {
    let start = 0
    for (let pos = 0; pos <= length; pos++) {
      if (pos < length && mask.ink[horizontal ? at * mask.width + pos : pos * mask.width + at]) {
        continue
      }
      if (pos - start >= minimum) {
        // Neighboring rows of ink are the same printed stroke only if their spans overlap.
        const group = groups.find(g => g.last === at - 1 &&
          Math.min(pos - 1, g.to) - Math.max(start, g.from) >= 0.75 * Math.min(pos - start, g.to - g.from))
        if (group) {
          group.last = at
          if (pos - start >= group.to - group.from + 1) {
            group.from = start
            group.to = pos - 1
          }
        } else {
          groups.push({ first: at, last: at, at, from: start, to: pos - 1 })
        }
      }
      start = pos + 1
    }
  }
  return groups.filter(g => g.last - g.first < (g.to - g.from) * 0.25)
    .map(g => ({ at: (g.first + g.last) / 2, from: g.from, to: g.to }))
}

const directions = Array.from({ length: 32 }, (_, i) => [Math.cos(i * Math.PI / 16), Math.sin(i * Math.PI / 16)])

function meterRim(mask: Ink, x: number, y: number, gap: number) {
  const ink = (dx: number, dy: number) => {
    const u = Math.round(x + dx), v = Math.round(y + dy)
    return u >= 0 && v >= 0 && u < mask.width && v < mask.height && mask.ink[v * mask.width + u] === 1
  }
  // The leads end at the inside of the rim; slight ellipticity and print thickness shift that endpoint.
  const radius = gap / 2 + 1
  const tolerance = Math.max(1.5, radius * 0.13)
  const ring = directions.filter(([dx, dy]) => [-tolerance, 0, tolerance].some(d => ink((radius + d) * dx, (radius + d) * dy)))
  if (ring.length < directions.length * 0.88) {
    return false
  }
  // Lamp crosses reach all four diagonal quadrants. Meter letters are contained inside the rim.
  return ![-1, 1].every(dx => [-1, 1].every(dy =>
    [0.47, 0.55].some(r => ink(dx * radius * r, dy * radius * r))))
}

/** Straight strokes and inline meter centers measured in the original page's 0–1000 coordinates. */
export function printedLayout(raster: Raster, region: PhotoRegion): PrintedLayout | undefined {
  const mask = cropInk(raster, region)
  if (!mask) {
    return
  }
  const horizontal = strokes(mask, true), vertical = strokes(mask, false)
  if (horizontal.length < 2 || vertical.length < 2 || horizontal.length + vertical.length > 240) {
    return
  }
  const crosses = (h: Stroke, v: Stroke) =>
    h.from - 2 <= v.at && v.at <= h.to + 2 && v.from - 2 <= h.at && h.at <= v.to + 2
  if (horizontal.filter(h => vertical.some(v => crosses(h, v))).length < 2) {
    return
  }
  const page = (value: number, axis: 0 | 1) => {
    const length = axis ? raster.height : raster.width
    const origin = Math.round(region[axis] * length / 1000)
    const extent = Math.round(region[axis + 2] * length / 1000) - origin
    return Math.round((origin + (value + 0.5) * extent / (axis ? mask.height : mask.width)) * 1000 / length)
  }
  const meters: PrintedLayout['meters'] = []
  for (const axis of ['horizontal', 'vertical'] as const) {
    const across = axis === 'horizontal'
    const segments = across ? horizontal : vertical
    for (const lead of segments) {
      const next = segments.filter(s => s.from > lead.to && Math.abs(s.at - lead.at) <= 2)
        .sort((a, b) => a.from - b.from)[0]
      if (!next) {
        continue
      }
      const gap = next.from - lead.to
      if (gap < 8 || gap > Math.min(mask.width, mask.height) * 0.32) {
        continue
      }
      const center = (next.from + lead.to) / 2, at = (next.at + lead.at) / 2
      const x = across ? center : at, y = across ? at : center
      if (meterRim(mask, x, y, gap)) {
        meters.push({ x: page(x, 0), y: page(y, 1), axis })
      }
    }
  }
  return {
    pageAspect: raster.width / raster.height,
    horizontal: horizontal.map(s => ({ at: page(s.at, 1), from: page(s.from, 0), to: page(s.to, 0) })),
    vertical: vertical.map(s => ({ at: page(s.at, 0), from: page(s.from, 1), to: page(s.to, 1) })),
    meters,
  }
}
