export type PhotoRegion = readonly [number, number, number, number]
type Raster = { width: number; height: number; data: Uint8ClampedArray }
type Mask = { width: number; height: number; ink: Uint8Array }
type Meter = { x: number; y: number; r: number }
type Stroke = { center: number; at: number; length: number }
export type PrintedParallelMeterEvidence =
  | {
      axis: 'vertical'
      rails: ['top', 'bottom']
      positiveSide?: 'top' | 'bottom'
      meterPosition: 'left' | 'right'
    }
  | {
      axis: 'horizontal'
      rails: ['left', 'right']
      positiveSide?: 'left' | 'right'
      meterPosition: 'above' | 'below'
    }

const circleSamples = Array.from({ length: 40 }, (_, i) => {
  const angle = (2 * Math.PI * i) / 40
  return [Math.cos(angle), Math.sin(angle)]
})

export function cropInk(raster: Raster, region: PhotoRegion): Mask | undefined {
  if (region.length !== 4 || !region.every((v) => Number.isFinite(v) && v >= 0 && v <= 1000)) {
    return
  }
  const x0 = Math.round((region[0] * raster.width) / 1000),
    y0 = Math.round((region[1] * raster.height) / 1000)
  const w = Math.round((region[2] * raster.width) / 1000) - x0,
    h = Math.round((region[3] * raster.height) / 1000) - y0
  if (w < 32 || h < 32 || raster.data.length !== 4 * raster.width * raster.height) {
    return
  }
  const scale = Math.min(1, 400 / Math.max(w, h))
  const width = Math.round(w * scale),
    height = Math.round(h * scale)
  const gray = new Uint8Array(width * height),
    integral = new Uint32Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y++) {
    let sum = 0
    for (let x = 0; x < width; x++) {
      const i =
        4 *
        ((y0 + Math.floor(((y + 0.5) * h) / height)) * raster.width +
          x0 +
          Math.floor(((x + 0.5) * w) / width))
      const value =
        raster.data[i + 3] < 180
          ? 255
          : (raster.data[i] + 2 * raster.data[i + 1] + raster.data[i + 2]) / 4
      sum += gray[y * width + x] = Math.round(value)
      integral[(y + 1) * (width + 1) + x + 1] = integral[y * (width + 1) + x + 1] + sum
    }
  }
  const ink = new Uint8Array(gray.length),
    radius = Math.max(6, Math.round(Math.min(width, height) / 10))
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - radius),
        right = Math.min(width, x + radius + 1)
      const top = Math.max(0, y - radius) * (width + 1),
        bottom = Math.min(height, y + radius + 1) * (width + 1)
      const sum =
        integral[bottom + right] -
        integral[top + right] -
        integral[bottom + left] +
        integral[top + left]
      const area = (right - left) * ((bottom - top) / (width + 1))
      ink[y * width + x] = Number(gray[y * width + x] + 21 < sum / area)
    }
  }
  return { width, height, ink }
}

function dark(m: Mask, x: number, y: number) {
  x = Math.round(x)
  y = Math.round(y)
  return x >= 0 && x < m.width && y >= 0 && y < m.height && m.ink[y * m.width + x] === 1
}

// A printed V is an isolated, tapering glyph inside a continuous circular rim.
function meters(m: Mask): Meter[] {
  const result: Meter[] = [],
    remaining = m.ink.slice(),
    pending = new Int32Array(remaining.length)
  let candidateCount = 0
  for (let seed = 0; seed < remaining.length; seed++) {
    if (!remaining[seed]) {
      continue
    }
    let count = 1,
      x0 = m.width,
      x1 = 0,
      y0 = m.height,
      y1 = 0
    pending[0] = seed
    remaining[seed] = 0
    while (count) {
      const at = pending[--count],
        x = at % m.width,
        y = Math.floor(at / m.width)
      x0 = Math.min(x, x0)
      x1 = Math.max(x, x1)
      y0 = Math.min(y, y0)
      y1 = Math.max(y, y1)
      for (let v = Math.max(0, y - 1); v <= Math.min(m.height - 1, y + 1); v++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(m.width - 1, x + 1); u++) {
          const next = v * m.width + u
          if (remaining[next]) {
            remaining[next] = 0
            pending[count++] = next
          }
        }
      }
    }
    const w = x1 - x0 + 1,
      h = y1 - y0 + 1
    if (w < 5 || h < 5 || w > 50 || w < 0.6 * h || w > 1.65 * h) {
      continue
    }
    const span = (fraction: number) => {
      const y = y0 + Math.round((h - 1) * fraction)
      let left = x1,
        right = x0
      for (let x = x0; x <= x1; x++) {
        if (dark(m, x, y)) {
          left = Math.min(left, x)
          right = Math.max(right, x)
        }
      }
      return { left, right, y }
    }
    const top = span(0.22),
      bottom = span(0.82)
    if (
      top.right - top.left < 0.54 * w ||
      bottom.right - bottom.left > 0.48 * w ||
      dark(m, (top.left + top.right) / 2, top.y)
    ) {
      continue
    }
    if (++candidateCount > 48) {
      return []
    }
    let best: Meter | undefined,
      bestScore = 0.86
    const size = Math.max(w, h),
      offset = Math.max(1, Math.round(size * 0.16))
    for (let dy = -offset; dy <= offset; dy++) {
      for (let dx = -offset; dx <= offset; dx++) {
        const x = (x0 + x1) / 2 + dx,
          y = (y0 + y1) / 2 + dy
        for (let r = Math.max(4, Math.floor(0.75 * size)); r <= 1.6 * size; r++) {
          let hits = 0
          const tolerance = Math.max(1, Math.round(r / 15))
          for (const [c, s] of circleSamples) {
            if (
              dark(m, x + r * c, y + r * s) ||
              dark(m, x + (r - tolerance) * c, y + (r - tolerance) * s) ||
              dark(m, x + (r + tolerance) * c, y + (r + tolerance) * s)
            ) {
              hits++
            }
          }
          if (hits / 40 > bestScore) {
            bestScore = hits / 40
            best = { x, y, r }
          }
        }
      }
    }
    if (best) {
      result.push(best)
    }
  }
  return result
}

function parallelRails(
  m: Mask,
  meter: Meter,
  vertical: boolean
): PrintedParallelMeterEvidence | undefined {
  const across = vertical ? m.width : m.height,
    along = vertical ? m.height : m.width
  const uMeter = vertical ? meter.x : meter.y,
    vMeter = vertical ? meter.y : meter.x,
    r = meter.r
  const ink = (u: number, v: number) => (vertical ? dark(m, u, v) : dark(m, v, u))
  const strokes: Stroke[] = []
  for (let v = 0; v < along; v++) {
    for (let u = 0; u < across; ) {
      if (!ink(u, v)) {
        u++
        continue
      }
      const start = u++
      while (u < across && ink(u, v)) {
        u++
      }
      const length = u - start,
        center = (start + u - 1) / 2
      if (length >= 0.45 * r && length <= 3.1 * r && Math.abs(center - uMeter) > 2.3 * r) {
        strokes.push({ at: v, center, length })
        if (strokes.length > 1500) {
          return
        }
      }
    }
  }
  const tolerance = Math.max(1, Math.round(r * 0.14))
  function continuous(fixed: number, from: number, to: number, cross: boolean) {
    let gap = 0,
      misses = 0
    for (let t = Math.ceil(Math.min(from, to)); t <= Math.floor(Math.max(from, to)); t++) {
      let hit = false
      for (let d = -tolerance; d <= tolerance; d++) {
        if (cross ? ink(t, fixed + d) : ink(fixed + d, t)) {
          hit = true
          break
        }
      }
      if (hit) {
        gap = 0
      } else if (++gap > 1 || ++misses > 0.05 * Math.abs(from - to)) {
        return false
      }
    }
    return true
  }
  function rail(uCell: number, plate: number, side: -1 | 1) {
    const rim = vMeter + side * r
    const start = Math.round(
      (side < 0 ? Math.min(plate, rim) : Math.max(plate, rim)) + side * Math.max(3, r / 2)
    )
    const beyond = Math.max(4, Math.round(0.55 * r))
    const endsAtRail = (u: number, v: number) =>
      !continuous(u, v + side * (tolerance + 1), v + side * beyond, false)
    for (let v = start; v >= 0 && v < along; v += side) {
      // A stem that passes straight through this rail might be an unconnected crossing.
      if (v < beyond || v + beyond >= along) {
        continue
      }
      if (
        continuous(v, uCell, uMeter, true) &&
        continuous(uCell, v, plate, false) &&
        continuous(uMeter, v, rim, false) &&
        endsAtRail(uCell, v) &&
        endsAtRail(uMeter, v)
      ) {
        return true
      }
    }
    return false
  }
  let cell: { u: number; v: number; firstLong?: boolean } | undefined
  let candidateCount = 0
  for (let i = 0; i < strokes.length; i++) {
    for (let j = i + 1; j < strokes.length; j++) {
      const first = strokes[i],
        second = strokes[j],
        gap = second.at - first.at
      if (gap > 1.05 * r) {
        break
      }
      if (gap < Math.max(3, 0.2 * r) || Math.abs(first.center - second.center) > 0.28 * r) {
        continue
      }
      const long = Math.max(first.length, second.length),
        short = Math.min(first.length, second.length)
      if (long < 1.22 * r || short / long > 0.76 || short / long < 0.27) {
        continue
      }
      const u = (first.center + second.center) / 2,
        v = (first.at + second.at) / 2
      if (ink(u, v)) {
        continue
      }
      if (++candidateCount > 640) {
        return
      }
      if (!rail(u, first.at, -1) || !rail(u, second.at, 1)) {
        continue
      }
      const firstLong = first.length > second.length
      if (!cell) {
        cell = { u, v, firstLong }
      } else {
        if (Math.abs(u - cell.u) > r / 2 || Math.abs(v - cell.v) > r / 2) {
          return
        }
        if (cell.firstLong !== firstLong) {
          cell.firstLong = undefined
        }
      }
    }
  }
  if (!cell) {
    return
  }
  if (vertical) {
    return {
      axis: 'vertical',
      rails: ['top', 'bottom'],
      meterPosition: uMeter < cell.u ? 'left' : 'right',
      ...(cell.firstLong === undefined ? {} : { positiveSide: cell.firstLong ? 'top' : 'bottom' }),
    }
  }
  return {
    axis: 'horizontal',
    rails: ['left', 'right'],
    meterPosition: uMeter < cell.u ? 'above' : 'below',
    ...(cell.firstLong === undefined ? {} : { positiveSide: cell.firstLong ? 'left' : 'right' }),
  }
}

/** Positive evidence requires two separate component branches and two uninterrupted rails in this option. */
export function printedParallelMeter(
  raster: Raster,
  region: PhotoRegion
): PrintedParallelMeterEvidence | undefined {
  const mask = cropInk(raster, region)
  if (!mask) {
    return
  }
  const found = meters(mask)
  if (found.length !== 1) {
    return
  }
  const vertical = parallelRails(mask, found[0], true),
    horizontal = parallelRails(mask, found[0], false)
  return vertical && horizontal ? undefined : (vertical ?? horizontal)
}
