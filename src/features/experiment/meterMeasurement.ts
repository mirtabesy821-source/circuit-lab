import { isSupply, terminals, type CircuitGraph, type Piece } from './editorGraph.js'
import { conductiveNodeGroups, inspectCircuit } from './inspectCircuit.js'

export type VoltageMeasurement = {
  state: 'across' | 'nodes' | 'same-node' | 'disconnected'
  positivePins: Set<string>
  negativePins: Set<string>
  missing: ('a' | 'b')[]
  targetIds: string[]
  seriesGroups: string[][]
}

type Span = { a: string; b: string }

function seriesBetween(start: string, end: string, incident: Map<string, string[]>, loads: Map<string, Span>) {
  const groups: string[][] = []
  for (const first of incident.get(start) ?? []) {
    let node = start, id = first
    const path: string[] = []
    let load = loads.get(id)
    while (load) {
      path.push(id)
      node = load.a === node ? load.b : load.a
      if (node === end) {
        if (path.length > 1) {
          groups.push(path)
        }
        break
      }
      const next = incident.get(node)
      if (node === start || next?.length !== 2) {
        break
      }
      id = next[0] === id ? next[1] : next[0]
      load = loads.get(id)
    }
  }
  return groups
}

export function voltageMeasurement(
  graph: CircuitGraph, meter: Piece, inspection = inspectCircuit(graph)
): VoltageMeasurement {
  const nodes = conductiveNodeGroups(graph, inspection)
  const [plus, minus] = terminals(meter)
  const node = (pin: string) => nodes.get(pin) ?? pin
  const positive = node(plus), negative = node(minus)
  const result: VoltageMeasurement = {
    state: 'nodes', positivePins: new Set(), negativePins: new Set(), missing: [], targetIds: [], seriesGroups: [],
  }
  for (const [pin, group] of nodes) {
    if (group === positive) {
      result.positivePins.add(pin)
    }
    if (group === negative) {
      result.negativePins.add(pin)
    }
  }
  if (positive === negative) {
    result.state = 'same-node'
    return result
  }

  const wired = new Set(graph.wires.flat())
  const attached = new Set<string>()
  const incident = new Map<string, string[]>()
  const loads = new Map<string, Span>()
  const targets: Piece[] = []
  for (const part of graph.parts) {
    if (part.id === meter.id || (part.kind === 'junction' && !part.nodeLabel)) {
      continue
    }
    const pins = terminals(part)
    const connections = new Set(pins.filter(pin => wired.has(pin)).map(node))
    for (const group of connections) {
      attached.add(group)
    }
    const ends = [...new Set(pins.map(node))]
    if (ends.length < 2) {
      continue
    }
    for (const group of ends) {
      const ids = incident.get(group) ?? []
      ids.push(part.id)
      incident.set(group, ids)
    }
    if (part.auxiliary || part.kind === 'voltmeter') {
      continue
    }
    // A rheostat used with two terminals presents one voltage span. A three-node divider has two sections.
    const span = part.kind === 'rheostat' ? [...connections] : pins.length === 2 ? ends : []
    if (span.length !== 2) {
      continue
    }
    const [a, b] = span
    if ((a === positive && b === negative) || (a === negative && b === positive)) {
      targets.push(part)
    }
    if (part.closed && !isSupply(part) && part.kind !== 'switch' && part.kind !== 'fuse') {
      loads.set(part.id, { a, b })
    }
  }
  if (!attached.has(positive)) {
    result.missing.push('a')
  }
  if (!attached.has(negative)) {
    result.missing.push('b')
  }
  if (result.missing.length) {
    result.state = 'disconnected'
    return result
  }
  result.targetIds = targets.sort((a, b) => Number(isSupply(a)) - Number(isSupply(b))).map(p => p.id)
  result.seriesGroups = seriesBetween(positive, negative, incident, loads)
  if (result.targetIds.length || result.seriesGroups.length) {
    result.state = 'across'
  }
  return result
}
