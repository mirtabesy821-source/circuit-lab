import { checkPrintedWiring } from '../features/experiment/checkPrintedWiring.js'
import { printedParallelMeter, type PhotoRegion } from '../features/experiment/printedParallelMeter.js'
import { throwIfAborted } from '../utils/abort.js'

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
    if (error instanceof DOMException && error.name === 'InvalidStateError') return undefined
    throw error
  }
  const canvas = document.createElement('canvas')
  try {
    throwIfAborted(signal)
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return undefined
    context.fillStyle = 'white'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const raster = context.getImageData(0, 0, canvas.width, canvas.height)
    const single = checkPrintedWiring(raster)
    return {
      single,
      regionMeter: single ? undefined : (region: PhotoRegion) => printedParallelMeter(raster, region),
    }
  } finally {
    bitmap.close()
    canvas.width = canvas.height = 0
  }
}
