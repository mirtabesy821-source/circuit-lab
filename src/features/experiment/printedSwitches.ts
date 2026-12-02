export type OpenBlade = { x: number; y: number; axis: 'horizontal' | 'vertical' }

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
        const gap = start - previousEnd
        const lead = Math.max(5, Math.ceil(gap * 0.37))
        if (gap >= 8 && gap <= 65 && previousRun >= lead && x - start >= lead) {
          for (const forward of [true, false]) {
            const dir = forward ? 1 : -1, pivot = forward ? previousEnd : start
            const contact = forward ? start : previousEnd
            // A fixed contact ends on the baseline. A resistor or a printed box has a wall here.
            if ([-1, 1].some(s => [-1, 0, 1].some(dx => at(contact + dx, y + s * 4)))) {
              continue
            }
            const blade = [-1, 1].some(s => [0.33, 0.45, 0.58, 0.72, 0.9, 1.15].some(slope => {
              for (let d = 2; d <= gap * 0.68; d++) {
                const u = pivot + dir * d, v = y + s * Math.round(d * slope)
                if (![0, -1, 1, -2, 2].some(off => at(u, v + off))) {
                  return false
                }
              }
              return !at(pivot + dir * Math.round(gap * 0.6), y - s * 3)
            }))
            if (blade) {
              const mid = (previousEnd + start) / 2, px = horizontal ? mid : y, py = horizontal ? y : mid
              const axis = horizontal ? 'horizontal' : 'vertical'
              const nx = Math.round(px * 1000 / width), ny = Math.round(py * 1000 / height)
              if (!marks.some(m => m.axis === axis && Math.abs(m.x - nx) <= Math.max(5, 4000 / width) &&
                  Math.abs(m.y - ny) <= Math.max(5, 4000 / height))) {
                marks.push({ x: nx, y: ny, axis })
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
