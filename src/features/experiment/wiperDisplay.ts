import { PIN, type Point } from './board.js'
import { pairKey, type Piece, type Wire } from './editorGraph.js'
import { RHEOSTAT_WIPER_Y } from './teachingParts.js'

/** Join a schematic slider to its outward wire at the elbow where the wire leaves the slider rail. */
export function schematicWiperJoins(parts: readonly Piece[], wires: readonly Wire[],
  routes: readonly { points: readonly Point[] }[], labels?: Record<string, string>) {
  const anchors = new Map<string, number>(), folded = new Set<number>()
  const junctions = new Map(parts.filter(p => p.kind === 'junction' && !p.nodeLabel && !p.auxiliary).map(p => [p.id + '.a', p]))
  const incident = new Map<string, number[]>()
  wires.forEach((wire, i) => wire.forEach(pin => {
    const indices = incident.get(pin) ?? []
    indices.push(i)
    incident.set(pin, indices)
  }))
  for (const p of parts) {
    if (p.kind !== 'rheostat') {
      continue
    }
    const left = p.id + '.c', right = p.id + '.d'
    if (incident.has(left) === incident.has(right)) {
      continue
    }
    const pin = incident.has(left) ? left : right
    const attached = incident.get(pin) ?? []
    if (attached.length !== 1) {
      continue
    }
    const index = attached[0], [a, b] = wires[index]
    const end = a === pin ? b : a, junction = junctions.get(end), meeting = incident.get(end)
    if (!junction || meeting?.length !== 2 || labels?.[pairKey(a, b)]) {
      continue
    }
    const along = (q: Point) => (p.rotation ? p.y - q.y : q.x - p.x) * (p.flipped ? -1 : 1)
    const across = (q: Point) => p.rotation ? q.x - p.x : q.y - p.y
    const anchor = along(junction), contact = pin === left ? -PIN : PIN
    const overlapped = routes[index].points.every(q => Math.abs(across(q) - RHEOSTAT_WIPER_Y) <= 1 &&
      along(q) >= Math.min(contact, anchor) - 1 && along(q) <= Math.max(contact, anchor) + 1)
    if (Math.abs(anchor) > 24 || Math.abs(across(junction) - RHEOSTAT_WIPER_Y) > 1 || !overlapped) {
      continue
    }
    const next = meeting[0] === index ? meeting[1] : meeting[0]
    const path = routes[next].points
    const outward = wires[next][0] === end ? path[1] : path.at(-2)
    if (!outward || Math.abs(along(outward) - anchor) > 1 || across(outward) >= RHEOSTAT_WIPER_Y - 1) {
      continue
    }
    anchors.set(p.id, anchor)
    folded.add(index)
  }
  return { anchors, folded }
}
