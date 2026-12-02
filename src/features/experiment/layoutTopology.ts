import { isSupply, terminals, type CircuitGraph, type Piece } from './editorGraph.js'

export type Net = { devices: Piece[]; junctions: Piece[] }
export type Step = { part: Piece; left: Net; right: Net; reversed: boolean }
export type ShuntVoltmeter = { meter: Piece; target: Piece }

// A wire-connected net keeps its identity even when its drawing gains a bend or a bus tap.
export function readNets(graph: CircuitGraph) {
  const neighbors = Object.fromEntries(
    graph.parts.flatMap((p) => terminals(p).map((pin) => [pin, [] as string[]] as const))
  )
  for (const [a, b] of graph.wires) {
    neighbors[a].push(b)
    neighbors[b].push(a)
  }
  const netAt: Record<string, Net> = Object.create(null)
  for (const pin of Object.keys(neighbors)) {
    if (netAt[pin]) {
      continue
    }
    const net: Net = { devices: [], junctions: [] }
    const queue = [pin]
    netAt[pin] = net
    for (const member of queue) {
      const adjacent = neighbors[member]
      for (const other of adjacent) {
        if (!netAt[other]) {
          queue.push(other)
          netAt[other] = net
        }
      }
    }
  }
  for (const p of graph.parts) {
    const [a, b] = terminals(p)
    const left = netAt[a]
    if (p.kind === 'junction') {
      if (neighbors[a].length < 2) {
        return
      }
      left.junctions.push(p)
    } else {
      const right = netAt[b]
      if (left === right) {
        return
      }
      left.devices.push(p)
      right.devices.push(p)
    }
  }
  return netAt
}

export const reverseRow = (row: Step[]) =>
  [...row].reverse().map((s) => ({
    part: s.part,
    left: s.right,
    right: s.left,
    reversed: !s.reversed,
  }))

export function findShuntVoltmeters(devices: Piece[], netAt: Record<string, Net>): ShuntVoltmeter[] {
  const paired: ShuntVoltmeter[] = []
  const usedTargets = new Set<string>()
  for (const v of devices) {
    if (v.kind !== 'voltmeter') {
      continue
    }
    const va = netAt[v.id + '.a']
    const vb = netAt[v.id + '.b']
    const candidates = devices.filter((d) => {
      if (isSupply(d) || d.kind === 'switch' || d.kind === 'voltmeter') {
        return false
      }
      const da = netAt[d.id + '.a']
      const db = netAt[d.id + '.b']
      return (da === va && db === vb) || (da === vb && db === va)
    })
    if (candidates.length === 1 && !usedTargets.has(candidates[0].id)) {
      usedTargets.add(candidates[0].id)
      paired.push({ meter: v, target: candidates[0] })
    }
  }
  return paired
}

export function stripShunts(
  devices: Piece[],
  netAt: Record<string, Net>,
  shunts: ShuntVoltmeter[]
): { coreDevices: Piece[]; coreNetAt: Record<string, Net> } {
  const meterSet = new Set(shunts.map((s) => s.meter))
  const coreDevices = devices.filter((d) => !meterSet.has(d))
  const cloned = new Map<Net, Net>()
  for (const net of new Set(Object.values(netAt))) {
    cloned.set(net, {
      devices: net.devices.filter((d) => !meterSet.has(d)),
      junctions: net.junctions,
    })
  }
  const coreNetAt: Record<string, Net> = Object.create(null)
  for (const [pin, net] of Object.entries(netAt)) {
    const partId = pin.slice(0, pin.indexOf('.'))
    if (shunts.some((s) => s.meter.id === partId)) {
      continue
    }
    const mapped = cloned.get(net)
    if (mapped) {
      coreNetAt[pin] = mapped
    }
  }
  return { coreDevices, coreNetAt }
}
