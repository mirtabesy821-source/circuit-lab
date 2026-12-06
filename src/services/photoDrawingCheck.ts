import { checkPrintedWiring } from '../features/experiment/checkPrintedWiring.js'
import { printedParallelMeter, type PhotoRegion } from '../features/experiment/printedParallelMeter.js'
import { throwIfAborted } from '../utils/abort.js'
import { diagramRegions } from '../features/experiment/diagramRegions.js'
import { printedCells } from '../features/experiment/printedCells.js'
import { printedOpenBlades } from '../features/experiment/printedSwitches.js'
import { printedResistors } from '../features/experiment/printedRheostats.js'
import { printedLayout, type PrintedLayout } from '../features/experiment/printedLayout.js'
import type { ImageDetailBlock, TextBlockParam } from './api/types.js'

/** Keep pixel scans bounded on large camera photos; the model still receives the original attachment. */
const maxEdge = 1800

export async function createPhotoDrawingChecks(
  blob: Blob,
  signal: AbortSignal
) {
  throwIfAborted(signal)
  if (
    typeof createImageBitmap !== 'function' ||
    !['image/jpeg', 'image/png', 'image/webp'].includes(blob.type)
  ) {
    return undefined
  }
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(blob)
  } catch (error) {
    throwIfAborted(signal)
    if (error instanceof DOMException && error.name === 'InvalidStateError') {
      return undefined
    }
    throw error
  }
  const canvas = document.createElement('canvas')
  try {
    throwIfAborted(signal)
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) {
      return undefined
    }
    context.fillStyle = 'white'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const raster = context.getImageData(0, 0, canvas.width, canvas.height)
    const single = checkPrintedWiring(raster)
    const regions = single ? [] : diagramRegions(raster)
    const details: (ImageDetailBlock | TextBlockParam)[] = []
    const detailBounds: PhotoRegion[] = []
    if (!single) {
      for (const box of regions) {
        const detail = document.createElement('canvas')
        const zoom = Math.min(6, 1000 / Math.max(box.width, box.height))
        detail.width = Math.round(box.width * zoom)
        detail.height = Math.round(box.height * zoom)
        const ctx = detail.getContext('2d')
        if (!ctx) {
          throw new Error('无法生成题图局部放大图。')
        }
        ctx.fillStyle = 'white'
        ctx.fillRect(0, 0, detail.width, detail.height)
        ctx.drawImage(bitmap, box.x / scale, box.y / scale, box.width / scale, box.height / scale,
          0, 0, detail.width, detail.height)
        const bounds: PhotoRegion = [
          Math.round(1000 * box.x / raster.width), Math.round(1000 * box.y / raster.height),
          Math.round(1000 * (box.x + box.width) / raster.width), Math.round(1000 * (box.y + box.height) / raster.height),
        ]
        detailBounds.push(bounds)
        const jpeg = detail.toDataURL('image/jpeg', 0.93)
        if (!jpeg.startsWith('data:image/jpeg;base64,')) {
          throw new Error('题图局部编码失败。')
        }
        details.push({ type: 'text', text: '同一原页的局部放大，原页坐标 ' +
          JSON.stringify(bounds) + '。' },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.slice(jpeg.indexOf(',') + 1) } })
        detail.width = detail.height = 0
      }
    }
    // Detail crops only guide zoom. The selected question's region filters these marks at verification.
    const cells = single ? [] : printedCells(raster)
    const layouts = new Map<string, PrintedLayout | undefined>()
    const resistors = printedResistors(raster, regions, cells)
    const localMarks = new Map<string, typeof resistors>()
    const selectedBox = (region: PhotoRegion) => {
      // Model boxes can clip the outermost rail. Use the measured ink box when both select the same figure.
      const matching = detailBounds.filter(([l, t, r, b]) => {
        const overlap = Math.max(0, Math.min(r, region[2]) - Math.max(l, region[0])) *
          Math.max(0, Math.min(b, region[3]) - Math.max(t, region[1]))
        const union = (r - l) * (b - t) + (region[2] - region[0]) * (region[3] - region[1]) - overlap
        return overlap >= 0.6 * union
      })
      return matching.length === 1 ? matching[0] : region
    }
    const regionResistors = (region: PhotoRegion) => {
      const box = selectedBox(region)
      if (detailBounds.includes(box)) {
        const inside = (p: { x: number; y: number }) => p.x >= box[0] && p.y >= box[1] && p.x <= box[2] && p.y <= box[3]
        return { fixed: resistors.fixed.filter(inside), rheostats: resistors.rheostats.filter(inside) }
      }
      const key = box.join(',')
      const cached = localMarks.get(key)
      if (cached) {
        return cached
      }
      const [x, y, right, bottom] = box.map((v, i) => Math.round(v * (i % 2 ? raster.height : raster.width) / 1000))
      const marks = printedResistors(raster, [{ x, y, width: right - x, height: bottom - y }], cells)
      localMarks.set(key, marks)
      return marks
    }
    return {
      single, details, cells, openBlades: single ? [] : printedOpenBlades(raster), ...resistors, regionResistors,
      regionMeter: single ? undefined : (region: PhotoRegion) => printedParallelMeter(raster, region),
      regionLayout: (region: PhotoRegion) => {
        const box = selectedBox(region)
        const key = box.join(',')
        if (!layouts.has(key)) {
          const layout = printedLayout(raster, box)
          if (layout) {
            const marks = regionResistors(region)
            layout.anchors = [...marks.fixed.map(p => ({ ...p, kind: 'resistor' as const })),
              ...marks.rheostats.map(p => ({ ...p, kind: 'rheostat' as const }))]
          }
          layouts.set(key, layout)
        }
        return layouts.get(key)
      },
    }
  } finally {
    bitmap.close()
    canvas.width = canvas.height = 0
  }
}
