export type PrintedCell = { x: number; y: number; positive: 'left' | 'right' | 'top' | 'bottom' }
type Plate = { at: number; mid: number; length: number }

/** Paired unequal plates with an insulating gap and two collinear external leads. */
export function printedCells({ width, height, data }: { width: number; height: number; data: Uint8ClampedArray }) {
  const found: PrintedCell[] = []
  const ink = new Uint8Array(width * height)
  for (let i = 0; i < ink.length; i++) {
    const p = i * 4
    ink[i] = Number(data[p + 3] > 170 && Math.max(data[p], data[p + 1], data[p + 2]) < 165)
  }
  for (const verticalPlates of [true, false]) {
    const breadth = verticalPlates ? width : height, depth = verticalPlates ? height : width
    const dark = (u: number, v: number) => u >= 0 && v >= 0 && u < breadth && v < depth &&
      Boolean(ink[verticalPlates ? v * width + u : u * width + v])
    const columns: Plate[][] = Array.from({ length: breadth }, () => [])
    for (let u = 0; u < breadth; u++) {
      let start = 0
      for (let v = 0; v <= depth; v++) {
        if (v < depth && dark(u, v)) {
          continue
        }
        const length = v - start
        if (length >= 5 && length <= 100) {
          columns[u].push({ at: u, mid: (start + v - 1) / 2, length })
        }
        start = v + 1
      }
    }
    for (const column of columns) {
      for (const a of column) {
        for (let u = a.at + 3; u < Math.min(breadth, a.at + a.length * 1.15); u++) {
          for (const b of columns[u]) {
            const long = Math.max(a.length, b.length), short = Math.min(a.length, b.length), gap = u - a.at
            if (long < 9 || short / long < 0.36 || short / long > 0.82 ||
              gap > long * 0.86 || gap < long * 0.12 || Math.abs(a.mid - b.mid) > Math.max(1.2, short * 0.09)) {
              continue
            }
            const mid = Math.round((a.mid + b.mid) / 2)
            const wire = (x: number) => dark(x, mid) || dark(x, mid - 1) || dark(x, mid + 1)
            const lead = Math.max(5, Math.ceil(long * 0.43))
            let continuous = true
            for (let k = 1; k <= lead && continuous; k++) {
              continuous = wire(a.at - k) && wire(b.at + k)
            }
            if (!continuous) {
              continue
            }
            // The centre of a cell has white paper between plates at and around the wire axis.
            const middle = Math.round((a.at + b.at) / 2)
            if (wire(middle) || dark(middle, mid - 2) || dark(middle, mid + 2)) {
              continue
            }
            const flank = Math.max(2, Math.round(long * 0.18))
            const shoulder = Math.max(2, Math.round(short * 0.34))
            const exteriorInk = [a.at - flank, b.at + flank].flatMap(x =>
              [dark(x, mid - shoulder), dark(x, mid + shoulder)]).filter(Boolean).length
            if (dark(middle, mid - shoulder) || dark(middle, mid + shoulder) || exteriorInk > 1) {
              continue
            }
            const x = Math.round(1000 * (verticalPlates ? middle : mid) / width)
            const y = Math.round(1000 * (verticalPlates ? mid : middle) / height)
            const positive = verticalPlates ? (a.length > b.length ? 'left' : 'right') : (a.length > b.length ? 'top' : 'bottom')
            if (!found.some(cell => Math.abs(cell.x - x) <= Math.max(3, 3000 / width) &&
                Math.abs(cell.y - y) <= Math.max(3, 3000 / height))) {
              found.push({ x, y, positive })
            }
          }
        }
      }
    }
  }
  return found
}
