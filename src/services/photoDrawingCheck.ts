import { checkPrintedWiring } from '../features/experiment/checkPrintedWiring.js'
import { printedParallelMeter, type PhotoRegion } from '../features/experiment/printedParallelMeter.js'
import { throwIfAborted } from '../utils/abort.js'
import { diagramRegions } from '../features/experiment/diagramRegions.js'
import { printedCells } from '../features/experiment/printedCells.js'
import { printedOpenBlades } from '../features/experiment/printedSwitches.js'
import { printedResistors } from '../features/experiment/printedRheostats.js'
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
        const bounds = [box.x / raster.width, box.y / raster.height,
          (box.x + box.width) / raster.width, (box.y + box.height) / raster.height]
        const jpeg = detail.toDataURL('image/jpeg', 0.93)
        if (!jpeg.startsWith('data:image/jpeg;base64,')) {
          throw new Error('题图局部编码失败。')
        }
        details.push({ type: 'text', text: '同一原页的局部放大，原页坐标 ' +
          JSON.stringify(bounds.map(n => Math.round(n * 1000))) + '。' },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.slice(jpeg.indexOf(',') + 1) } })
        detail.width = detail.height = 0
      }
    }
    // Detail crops only guide zoom. The selected question's region filters these marks at verification.
    const cells = single ? [] : printedCells(raster)
    return {
      single, details, cells, openBlades: single ? [] : printedOpenBlades(raster), ...printedResistors(raster, regions, cells),
      regionMeter: single ? undefined : (region: PhotoRegion) => printedParallelMeter(raster, region),
    }
  } finally {
    bitmap.close()
    canvas.width = canvas.height = 0
  }
}
