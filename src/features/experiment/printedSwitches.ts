export type OpenBlade = {
  x: number; y: number; axis: 'horizontal' | 'vertical'
  hinge: 'left' | 'right' | 'top' | 'bottom'
  bladeBelow: boolean
}

/** Look for a sloping blade attached to one end of a break in a straight wire. */
export function printedOpenBlades({ width, height, data }: { width: number; height: number; data: Uint8ClampedArray }) {
  const ink = new Uint8Array(width * height)
  for (let i = 0; i < ink.length; i++) {
    ink[i] = Number(data[4 * i + 3] > 165 && Math.max(data[4 * i], data[4 * i + 1], data[4 * i + 2]) < 165)
  }
  const marks: OpenBlade[] = []
  for (const horizontal of [true, false]) {
    const w = horizontal ? width : height, h = horizontal ? height : width
    const at = (x: number, y: number) => x >= 0 && x < w && y >= 0 && y < h &&
      Boolean(ink[horizontal ? y * width + x : x * width + y])
    for (let y = 4; y < h - 4; y++) {
      let previousEnd = -100, previousRun = 0
      for (let x = 0; x < w;) {
        if (!at(x, y)) {
          x++
          continue
        }
        const start = x
        while (x < w && at(x, y)) {
          x++
        }
        // A hollow hinge leaves a second, short mark on the wire axis inside the gap.
        if (x - start < 8) {
          continue
        }
        const gap = start - previousEnd
        const lead = Math.max(8, Math.ceil(gap * 0.42))
        // Two short arcs along the edge of a meter can look like two eight-pixel wire stubs.
        if (gap >= 8 && gap <= 65 && previousRun >= lead && x - start >= lead && Math.max(previousRun, x - start) >= 11) {
          for (const forward of [true, false]) {
            const dir = forward ? 1 : -1, pivot = forward ? previousEnd : start
            const contact = forward ? start : previousEnd
            // A fixed contact ends on the baseline. A resistor or a printed box has a wall here.
            if ([-1, 1].some(s => [-1, 0, 1].some(dx => at(contact + dx, y + s * 4)))) {
              continue
            }
            const solidHinge = [2, 3, 4, 5].some(back =>
              [-3, -2, -1, 0, 1, 2, 3].every(off => at(pivot - dir * back, y + off)))
            // A filled pivot moves the measured gap edge beyond the start of the sloping blade.
            const tip = Math.round(gap * (solidHinge ? 0.68 : 0.77))
            const side = [-1, 1].find(s => [0.34, 0.44, 0.55, 0.68, 0.82, 1, 1.2].some(slope =>
              [-1, 1, 3].some(offset => {
                for (let d = Math.max(3, Math.round(gap * 0.24)); d <= tip; d++) {
                  const u = pivot + dir * d, v = y + s * Math.round((d + offset) * slope)
                  if (![0, -1, 1].some(off => at(u, v + off))) {
                    return false
                  }
                }
                // A printed meter rim returns symmetrically to the baseline on its opposite side.
                return [0.42, 0.55, 0.7].every(f => {
                  const d = Math.round(gap * f)
                  return ![-1, 0, 1].some(off => at(pivot + dir * d, y - s * Math.round((d + offset) * slope) + off))
                })
              })))
            if (side !== undefined) {
              const mid = (previousEnd + start) / 2, px = horizontal ? mid : y, py = horizontal ? y : mid
              const axis = horizontal ? 'horizontal' : 'vertical'
              const nx = Math.round(px * 1000 / width), ny = Math.round(py * 1000 / height)
              if (!marks.some(m => m.axis === axis && Math.abs(m.x - nx) <= Math.max(5, 4000 / width) &&
                  Math.abs(m.y - ny) <= Math.max(5, 4000 / height))) {
                const hinge = horizontal ? (forward ? 'left' : 'right') : (forward ? 'top' : 'bottom')
                marks.push({ x: nx, y: ny, axis, hinge, bladeBelow: side > 0 })
              }
              break
            }
          }
        }
        previousEnd = x - 1
        previousRun = x - start
      }
    }
  }
  return marks
}
