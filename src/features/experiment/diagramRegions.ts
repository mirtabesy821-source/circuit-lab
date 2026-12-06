type Raster = { width: number; height: number; data: Uint8ClampedArray }
export type DiagramBox = { x: number; y: number; width: number; height: number }

/** Group long printed strokes, which survive gaps at switches and cell plates, into detail views. */
export function diagramRegions({ width, height, data }: Raster): DiagramBox[] {
  if (Math.max(width, height) < 600) {
    return []
  }
  const tile = Math.max(5, Math.round(Math.max(width, height) / 150))
  const cols = Math.ceil(width / tile), rows = Math.ceil(height / tile)
  const grid = new Uint8Array(cols * rows)
  const ink = new Uint8Array(width * height)
  for (let i = 0; i < ink.length; i++) {
    const p = i * 4
    ink[i] = Number(data[p + 3] > 160 && (data[p] + 2 * data[p + 1] + data[p + 2]) / 4 < 165)
  }
  const minRun = Math.max(10, Math.round(tile * 1.6))
  for (const horizontal of [true, false]) {
    const length = horizontal ? width : height, lines = horizontal ? height : width
    for (let at = 0; at < lines; at++) {
      let start = 0
      for (let pos = 0; pos <= length; pos++) {
        if (pos < length && ink[horizontal ? at * width + pos : pos * width + at]) {
          continue
        }
        if (pos - start >= minRun) {
          const fixed = Math.floor(at / tile)
          for (let k = Math.floor(start / tile); k <= Math.floor((pos - 1) / tile); k++) {
            const long = pos - start >= 3 * tile
            grid[horizontal ? fixed * cols + k : k * cols + fixed] |= horizontal ? (long ? 5 : 1) : (long ? 10 : 2)
          }
        }
        start = pos + 1
      }
    }
  }
  const candidates: (DiagramBox & { score: number; strokes: number })[] = []
  for (let i = 0; i < grid.length; i++) {
    if (!grid[i]) {
      continue
    }
    const queue = [i]
    let left = cols, top = rows, right = 0, bottom = 0, across = 0, down = 0, strokes = 0
    const take = (index: number) => {
      across += Number(Boolean(grid[index] & 1))
      down += Number(Boolean(grid[index] & 2))
      strokes |= grid[index]
      grid[index] = 0
    }
    take(i)
    for (let j = 0; j < queue.length; j++) {
      const x = queue[j] % cols, y = Math.floor(queue[j] / cols)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      for (let v = Math.max(0, y - 1); v <= Math.min(rows - 1, y + 1); v++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(cols - 1, x + 1); u++) {
          const next = v * cols + u
          if (grid[next]) {
            take(next)
            queue.push(next)
          }
        }
      }
    }
    const w = (right - left + 1) * tile, h = (bottom - top + 1) * tile
    if (across < 7 || down < 5 || w < 4 * tile || h < 3 * tile ||
      w > 9 * h || h > 7 * w || w * h > width * height * 0.65) {
      continue
    }
    const margin = Math.round(Math.max(tile * 2, Math.max(w, h) * 0.10))
    const x = Math.max(0, left * tile - margin), y = Math.max(0, top * tile - margin)
    candidates.push({ x, y, width: Math.min(width, (right + 1) * tile + margin) - x,
      height: Math.min(height, (bottom + 1) * tile + margin) - y, score: Math.min(across, down), strokes })
  }
  // A cell gap or an open switch can split a single drawing into disjoint ink islands.
  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i]
    for (let j = i + 1; j < candidates.length; j++) {
      const b = candidates[j]
      const right = Math.max(a.x + a.width, b.x + b.width), bottom = Math.max(a.y + a.height, b.y + b.height)
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
      if (overlapX <= tile || overlapY <= tile || overlapX * overlapY < 0.12 * Math.min(a.width * a.height, b.width * b.height)) {
        continue
      }
      a.x = Math.min(a.x, b.x)
      a.y = Math.min(a.y, b.y)
      a.width = right - a.x
      a.height = bottom - a.y
      a.score += b.score
      a.strokes |= b.strokes
      candidates.splice(j, 1)
      j = i
    }
  }
  return candidates.filter(box => (box.strokes & 12) === 12 && box.width * box.height < width * height * 0.65)
    .sort((a, b) => b.score - a.score).slice(0, 6).sort((a, b) => a.y - b.y || a.x - b.x)
}
