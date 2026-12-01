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
  view: Bounds
) {
  const gap = 7,
    w = card.width,
    h = card.height
  const minX = area.left + gap,
    minY = area.top - h - gap
  const maxX = Math.max(minX, area.right - w - gap)
  const maxY = Math.ceil(Math.max(area.bottom, ...obstacles.map((o) => o.bottom)) + gap)
  const rows = new Set([
    minY,
    area.top + gap,
    maxY,
    area.bottom - h - gap,
    view.top + gap,
    view.bottom - h - gap,
    anchor.y - h / 2,
    anchor.y + gap,
    anchor.y - h - gap,
  ])
  for (const o of obstacles) {
    rows.add(o.top - gap - h)
    rows.add(o.bottom + gap)
  }
  const anchorVisible =
    anchor.x >= view.left &&
    anchor.x <= view.right &&
    anchor.y >= view.top &&
    anchor.y <= view.bottom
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
        const clipped = anchorVisible
          ? Math.max(0, view.left - left) +
            Math.max(0, right - view.right) +
            Math.max(0, view.top - top) +
            Math.max(0, bottom - view.bottom)
          : 0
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

function revealNoteBy(
  markerStart: number,
  markerEnd: number,
  cardStart: number,
  cardEnd: number,
  viewStart: number,
  viewEnd: number
) {
  const low = Math.min(markerStart, cardStart) - 4,
    high = Math.max(markerEnd, cardEnd) + 4
  const bothFit = high - low <= viewEnd - viewStart
  const start = bothFit ? low : cardStart,
    end = bothFit ? high : cardEnd
  return start < viewStart ? start - viewStart : Math.max(0, end - viewEnd)
}

export function positionFaultNote(
  scene: SVGSVGElement,
  card: HTMLElement,
  marker: SVGGElement,
  leader: SVGLineElement,
  routes: { points: Point[] }[],
  origins: readonly Point[],
  viewport: HTMLElement,
  surface: HTMLElement,
  reveal = true
) {
  const frame = scene.getBoundingClientRect(),
    size = card.getBoundingClientRect()
  const matrix = scene.getScreenCTM()
  if (!frame.width || !size.width || !matrix) {
    return
  }
  const project = (x: number, y: number): Point => ({
    x: matrix.a * x + matrix.c * y + matrix.e - frame.left,
    y: matrix.b * x + matrix.d * y + matrix.f - frame.top,
  })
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
      for (const origin of origins) {
        const start = project(a.x + origin.x, a.y + origin.y),
          end = project(b.x + origin.x, b.y + origin.y)
        obstacles.push({
          left: Math.min(start.x, end.x) - 2,
          right: Math.max(start.x, end.x) + 2,
          top: Math.min(start.y, end.y) - 2,
          bottom: Math.max(start.y, end.y) + 2,
        })
      }
    }
  }
  const viewportBox = bounds(viewport)
  const viewLeft = viewportBox.left + viewport.clientLeft,
    viewTop = viewportBox.top + viewport.clientTop
  const view = {
    left: viewLeft,
    top: viewTop,
    right: viewLeft + viewport.clientWidth,
    bottom: viewTop + viewport.clientHeight,
  }
  const surfaceBox = surface.getBoundingClientRect()
  const offsetX = frame.left - surfaceBox.left - surface.clientLeft
  const oldPad = parseFloat(surface.style.paddingTop) || 0
  const offsetY = frame.top - surfaceBox.top - surface.clientTop - oldPad
  const { left, top } = findNoteSpace(
    anchor,
    size,
    { left: -offsetX, top: 0, right: surface.clientWidth - offsetX, bottom: frame.height },
    obstacles,
    view
  )
  card.style.left = offsetX + left + 'px'
  const topPad = Math.max(0, Math.ceil(7 - offsetY - top))
  card.style.top = offsetY + topPad + top + 'px'
  card.style.visibility = 'visible'
  surface.style.paddingTop = topPad + 'px'
  surface.style.paddingBottom = Math.max(0, Math.ceil(top + size.height + 7 - frame.height)) + 'px'
  const x = clamp(anchor.x, left, left + size.width),
    y = clamp(anchor.y, top, top + size.height)
  const dx = x - anchor.x,
    dy = y - anchor.y,
    dist = Math.hypot(dx, dy)
  const radius = Math.min(dist, (m.right - m.left) / 2)
  leader.setAttribute('x1', String(offsetX + anchor.x + (dx * radius) / (dist || 1)))
  leader.setAttribute('y1', String(offsetY + topPad + anchor.y + (dy * radius) / (dist || 1)))
  leader.setAttribute('x2', String(offsetX + x))
  leader.setAttribute('y2', String(offsetY + topPad + y))
  if (reveal) {
    const padChange = topPad - oldPad
    viewport.scrollLeft += revealNoteBy(
      m.left,
      m.right,
      left,
      left + size.width,
      view.left,
      view.right
    )
    viewport.scrollTop += revealNoteBy(
      m.top,
      m.bottom,
      top,
      top + size.height,
      view.top - padChange,
      view.bottom - padChange
    )
  }
}
