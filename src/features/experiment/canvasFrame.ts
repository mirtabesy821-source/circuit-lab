import type { Point } from './board.js'
import { partInsets, type Piece } from './editorGraph.js'
import { captionBounds, type PartCaptions } from './partCaption.js'
import { portsFor } from './teachingParts.js'

type Bounds = { left: number; right: number; top: number; bottom: number }

export function drawingBounds(parts: readonly Piece[], labels: ReadonlyMap<string, PartCaptions>,
  paths: readonly (readonly Point[])[], view: 'schematic' | 'physical'): Bounds | undefined {
  if (!parts.length) {
    return
  }
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity }
  const include = (x: number, y: number) => {
    box.left = Math.min(box.left, x)
    box.right = Math.max(box.right, x)
    box.top = Math.min(box.top, y)
    box.bottom = Math.max(box.bottom, y)
  }
  for (const p of parts) {
    const margin = p.kind === 'junction' && !p.nodeLabel
      ? { left: 4, right: 4, top: 4, bottom: 4 } : partInsets(p.kind, p.rotation)
    include(p.x - margin.left, p.y - margin.top)
    include(p.x + margin.right, p.y + margin.bottom)
    for (const port of portsFor(p.kind, p.rotation, p.flipped)) {
      include(p.x + port.x, p.y + port.y)
    }
    const caption = labels.get(p.id)?.[view]
    if (caption) {
      const b = captionBounds(caption)
      include(b.left, b.top)
      include(b.right, b.bottom)
    }
  }
  for (const path of paths) {
    for (const p of path) {
      include(p.x, p.y)
    }
  }
  return box
}

export function centeredFrame(bounds: Bounds, stage: { width: number; height: number }) {
  // Leave a printable margin around symbols, meter readings and labels at every window size.
  const scale = Math.min(1.4, stage.width / (bounds.right - bounds.left + 48),
    stage.height / (bounds.bottom - bounds.top + 48))
  const width = stage.width / scale, height = stage.height / scale
  return { x: (bounds.left + bounds.right - width) / 2, y: (bounds.top + bounds.bottom - height) / 2,
    width, height, scale }
}
