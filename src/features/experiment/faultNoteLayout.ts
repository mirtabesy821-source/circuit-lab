import type { Point } from './board.js'

export type Bounds = { left: number; top: number; right: number; bottom: number }
type Size = { width: number; height: number }
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

// On each candidate row, merge the horizontal ranges in which the card would hit the drawing.
export function findNoteSpace(
  anchor: Point,
  card: Size,
  area: Bounds,
  obstacles: Bounds[],
  view: Pick<Bounds, 'left' | 'right'>
) {
  const gap = 7,
    w = card.width,
    h = card.height
  const minX = area.left + gap,
    minY = area.top - h - gap
  const maxX = Math.ceil(Math.max(area.right, ...obstacles.map((o) => o.right)) + gap)
  const maxY = Math.ceil(Math.max(area.bottom, ...obstacles.map((o) => o.bottom)) + gap)
  const rows = new Set([
    minY,
    area.top + gap,
    maxY,
    area.bottom - h - gap,
    anchor.y - h / 2,
    anchor.y + gap,
    anchor.y - h - gap,
  ])
  for (const o of obstacles) {
    rows.add(o.top - gap - h)
    rows.add(o.bottom + gap)
  }
  const inView = anchor.x >= view.left && anchor.x <= view.right
  let best = { left: maxX, top: clamp(anchor.y - h / 2, minY, maxY) },
    bestScore = Infinity
  for (const top of rows) {
    if (top < minY || top > maxY) {
      continue
    }
    const blocked = obstacles
      .filter((o) => top < o.bottom + gap && top + h > o.top - gap)
      .map((o) => ({ lo: o.left - gap - w, hi: o.right + gap }))
      .sort((a, b) => a.lo - b.lo)
    const consider = (lo: number, hi: number) => {
      if (lo > hi) {
        return
      }
      for (const preferred of [
        anchor.x - w / 2,
        area.right - w - gap,
        view.left + gap,
        view.right - w - gap,
      ]) {
        const left = clamp(preferred, lo, hi),
          right = left + w,
          bottom = top + h
        const dx = anchor.x - clamp(anchor.x, left, right),
          dy = anchor.y - clamp(anchor.y, top, bottom)
        const extension =
          Math.max(0, right + gap - area.right) +
          Math.max(0, bottom + gap - area.bottom) +
          Math.max(0, area.top + gap - top)
        const clipped = inView ? Math.max(0, view.left - left) + Math.max(0, right - view.right) : 0
        const score =
          Math.hypot(dx, dy) +
          0.15 * Math.hypot(anchor.x - left - w / 2, anchor.y - top - h / 2) +
          extension * 0.6 +
          (extension > 0 ? 36 : 0) +
          clipped * 0.8
        if (score < bestScore) {
          bestScore = score
          best = { left, top }
        }
      }
    }
    let cursor = minX
    for (const { lo, hi } of blocked) {
      if (hi <= cursor) {
        continue
      }
      consider(cursor, Math.min(lo, maxX))
      cursor = Math.max(cursor, hi)
      if (cursor > maxX) {
        break
      }
    }
    consider(cursor, maxX)
  }
  return best
}

export function positionFaultNote(
  scene: SVGSVGElement,
  card: HTMLElement,
  marker: SVGGElement,
  leader: SVGLineElement,
  routes: { points: Point[] }[],
  shift: number,
  viewport: HTMLElement,
  surface: HTMLElement
) {
  const frame = scene.getBoundingClientRect(),
    size = card.getBoundingClientRect()
  if (!frame.width || !size.width) {
    return
  }
  const scale = frame.width / scene.viewBox.baseVal.width
  const bounds = (el: Element): Bounds => {
    const r = el.getBoundingClientRect()
    return {
      left: r.left - frame.left,
      top: r.top - frame.top,
      right: r.right - frame.left,
      bottom: r.bottom - frame.top,
    }
  }
  const m = bounds(marker)
  const anchor = { x: (m.left + m.right) / 2, y: (m.top + m.bottom) / 2 }
  const obstacles = Array.from(
    scene.querySelectorAll(
      '[data-part], [data-junction], [data-note-obstacle], g[role="group"] > text'
    ),
    bounds
  )
  // Use each actual wire segment. A rectangular circuit's empty interior is a usable label position.
  for (const { points } of routes) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i]
      for (const offset of [0, shift]) {
        obstacles.push({
          left: (Math.min(a.x, b.x) + offset) * scale - 2,
          right: (Math.max(a.x, b.x) + offset) * scale + 2,
          top: Math.min(a.y, b.y) * scale - 2,
          bottom: Math.max(a.y, b.y) * scale + 2,
        })
      }
    }
  }
  const view = bounds(viewport)
  const { left, top } = findNoteSpace(
    anchor,
    size,
    { left: shift * scale - size.width / 2, top: 0, right: frame.width, bottom: frame.height },
    obstacles,
    view
  )
  card.style.left = left + 'px'
  const topPad = Math.max(0, Math.ceil(7 - top))
  card.style.top = topPad + top + 'px'
  card.style.visibility = 'visible'
  surface.style.paddingTop = topPad + 'px'
  surface.style.paddingBottom = Math.max(0, Math.ceil(top + size.height + 7 - frame.height)) + 'px'
  const x = clamp(anchor.x, left, left + size.width),
    y = clamp(anchor.y, top, top + size.height)
  const dx = x - anchor.x,
    dy = y - anchor.y,
    dist = Math.hypot(dx, dy)
  const radius = Math.min(dist, (m.right - m.left) / 2)
  leader.setAttribute('x1', String(anchor.x + (dx * radius) / (dist || 1)))
  leader.setAttribute('y1', String(topPad + anchor.y + (dy * radius) / (dist || 1)))
  leader.setAttribute('x2', String(x))
  leader.setAttribute('y2', String(topPad + y))
  // When a visible marker was opened at a narrow screen's edge, keep it and the card in view together.
  const lo = Math.min(m.left, left) - 4,
    hi = Math.max(m.right, left + size.width) + 4
  if (anchor.x >= view.left && anchor.x <= view.right && hi - lo <= viewport.clientWidth) {
    if (lo < view.left) {
      viewport.scrollLeft += lo - view.left
    } else if (hi > view.right) {
      viewport.scrollLeft += hi - view.right
    }
  }
}
