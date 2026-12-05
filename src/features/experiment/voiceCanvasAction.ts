import { markChanges, type Piece, type Workspace } from './editorGraph.js'

export type VoiceCanvasAction = {
  graphIndex: number
  version: number
  kind: 'add' | 'set' | 'wire' | 'remove'
  partId?: string
}

/** Use the committed diagram, including its active index when sheets reuse the same part IDs. */
export function voiceCanvasAction(before: Workspace | undefined, after: Workspace): VoiceCanvasAction | undefined {
  const graph = after.graphs[after.active]
  const previous = before?.graphs[after.active]
  if (graph === previous) {
    return
  }
  const place = { graphIndex: after.active, version: after.version }
  const visible = (part: Piece) => part.kind !== 'junction' && !part.auxiliary
  const parts = graph.parts.filter(visible)
  const added = parts.find(part => !previous?.parts.some(old => old.id === part.id))
  if (added) {
    return { ...place, kind: 'add', partId: added.id }
  }
  if (!previous?.parts.length) {
    return
  }
  const changes = markChanges(previous, graph).changes
  if (!changes) {
    return
  }
  const changed = parts.find(part => changes.parts.includes(part.id))
  if (changed) {
    return { ...place, kind: 'set', partId: changed.id }
  }
  if (changes.removedParts.length) {
    return { ...place, kind: 'remove' }
  }
  const wire = changes.wires[0]?.split('|') ?? changes.removedWires[0]
  if (wire) {
    const ends = wire.map(pin => pin.split('.')[0])
    const target = parts.find(part => ends.includes(part.id))
    return { ...place, kind: 'wire', partId: target?.id }
  }
  return undefined
}
