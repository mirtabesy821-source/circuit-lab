import { isSupply, pairKey, terminals, type CircuitGraph, type Piece } from './editorGraph.js'
import { conductiveNodeGroups, type inspectCircuit } from './inspectCircuit.js'
import { resolvedParams } from './partParams.js'

type CurrentBranch = 'series' | 'main' | 'branch' | 'disconnected' | 'bypassed' | 'supplyShort' | 'acrossSupply'
type Step = { to: string; through?: Piece }

export function currentMeasurement(graph: CircuitGraph, meter: Piece, inspection: ReturnType<typeof inspectCircuit>) {
  const connections = new Map<string, Step[]>()
  function link(a: string, b: string, through?: Piece) {
    for (const [from, to] of [[a, b], [b, a]]) {
      const steps = connections.get(from) ?? []
      steps.push({ to, through })
      connections.set(from, steps)
    }
  }
  for (const [a, b] of graph.wires) {
    link(a, b)
  }
  const [positive, negative] = terminals(meter)
  const boundaries = new Set<string>()
  for (const part of graph.parts) {
    if (part.id === meter.id || part.kind === 'junction') {
      continue
    }
    const ports = terminals(part)
    if (ports.length === 2) {
      link(ports[0], ports[1], part)
    } else if (part.kind === 'changeover') {
      link(ports[0], ports[part.closed ? 1 : 2], part)
      boundaries.add(ports[part.closed ? 2 : 1])
    } else {
      const used = ports.filter(pin => connections.has(pin))
      if (part.kind === 'rheostat' && used.length === 2) {
        link(used[0], used[1], part)
      } else {
        for (const pin of used) {
          boundaries.add(pin)
        }
      }
    }
  }

  const wires = new Set<string>(), pins = new Set<string>(), branch = new Set<Piece>()
  let fork = false, looseEnd = false
  for (const start of [positive, negative]) {
    let pin = start, previous = ''
    while (!pins.has(pin)) {
      pins.add(pin)
      if (boundaries.has(pin) || (previous && (pin === positive || pin === negative))) {
        break
      }
      const next = (connections.get(pin) ?? []).filter(step => step.to !== previous)
      if (next.length !== 1) {
        fork ||= next.length > 1
        looseEnd ||= next.length === 0
        break
      }
      const { to, through } = next[0]
      if (through) {
        branch.add(through)
      } else {
        wires.add(pairKey(pin, to))
      }
      previous = pin
      pin = to
    }
  }

  const sources = [...branch].filter(isSupply)
  const loads = [...branch].filter(p => !isSupply(p) &&
    !['switch', 'changeover', 'fuse', 'ammeter', 'galvanometer', 'voltmeter'].includes(p.kind))
  const interrupted = [...branch].filter(p => {
    const state = inspection.metrics.get(p.id)?.operatingState
    return (!p.closed && ['switch', 'lamp', 'fuse'].includes(p.kind)) || state === 'blown' || state === 'burned'
  }).map(p => p.id)
  const nodes = conductiveNodeGroups(graph, inspection, meter.id)
  const a = nodes.get(positive), b = nodes.get(negative)
  const acrossSupply = graph.parts.filter(isSupply).some(source => {
    const [p, n] = terminals(source).map(pin => nodes.get(pin))
    return (p === a && n === b) || (p === b && n === a)
  })
  let kind: CurrentBranch = 'branch'
  let targets: string[] = []
  if (looseEnd) {
    kind = 'disconnected'
  } else if (a === b) {
    kind = 'bypassed'
  } else if (acrossSupply) {
    kind = meter.kind === 'ammeter' && resolvedParams(meter).internalResistance === 0 ? 'supplyShort' : 'acrossSupply'
  } else if (fork && sources.length === 1 && graph.parts.filter(isSupply).length === 1) {
    kind = 'main'
    targets = [sources[0].id, ...loads.map(p => p.id)]
  } else if (loads.length) {
    kind = 'series'
    targets = loads.map(p => p.id)
  }
  return { kind, targets, wires, pins, interrupted }
}
