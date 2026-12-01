import type { Point } from './board.js'
import { pairKey, partDisplayAliases, type Piece, type Wire } from './editorGraph.js'
import { portsFor } from './teachingParts.js'

export function partShortPrefix(part: Piece, displayId = part.id): string {
  if (part.id.startsWith('load-')) {
    return part.name.slice(0, 1) || part.id
  }
  return displayId
}

export function pinBadge(
  pin: string,
  part: Piece,
  offset?: Point,
  displayId?: string
): { text: string; polarity?: 'pos' | 'neg' } {
  const dot = pin.indexOf('.')
  const port = dot >= 0 ? pin.slice(dot + 1) : ''
  const portIndex = 'abcde'.indexOf(port)
  const pt =
    offset ??
    portsFor(part.kind, part.rotation, part.flipped)[Math.max(0, portIndex)] ?? { x: 0, y: 0 }
  const prefix = partShortPrefix(part, displayId)

  switch (part.kind) {
    case 'junction':
      return { text: '' }
    case 'earth':
      return { text: 'PE' }
    case 'cell':
    case 'ammeter':
    case 'voltmeter':
    case 'galvanometer':
    case 'diode':
    case 'led':
      return port === 'a'
        ? { text: `${prefix}+`, polarity: 'pos' }
        : { text: `${prefix}−`, polarity: 'neg' }
    case 'ac':
      return port === 'a'
        ? { text: prefix === 'E' ? '火L' : `${prefix}火L`, polarity: 'pos' }
        : { text: prefix === 'E' ? '零N' : `${prefix}零N` }
    case 'rheostat': {
      const letter = ({ a: 'A', b: 'B', c: 'C', d: 'D' } as Record<string, string>)[port] ?? port.toUpperCase()
      return { text: `${prefix}${letter}` }
    }
    case 'changeover': {
      const label = ({ a: '动', b: 'b', c: 'c' } as Record<string, string>)[port] ?? port
      return { text: `${prefix}${label}` }
    }
    case 'transformer': {
      const label = ({ a: '原1', b: '原2', c: '副1', d: '副2' } as Record<string, string>)[port] ?? port
      return { text: `${prefix}${label}` }
    }
    case 'relay': {
      const label =
        ({ a: '线1', b: '线2', c: '动', d: '静1', e: '静2' } as Record<string, string>)[port] ?? port
      return { text: `${prefix}${label}` }
    }
    default: {
      const side =
        Math.abs(pt.y) > Math.abs(pt.x) ? (pt.y < 0 ? '上' : '下') : pt.x < 0 ? '左' : '右'
      return { text: `${prefix}${side}` }
    }
  }
}

function pinId(pin: string): string {
  const dot = pin.indexOf('.')
  return dot >= 0 ? pin.slice(0, dot) : pin
}

function isJunctionPin(pin: string, partMap: Map<string, Piece>): boolean {
  const id = pinId(pin)
  const part = partMap.get(id)
  return part ? part.kind === 'junction' : /^J/i.test(id)
}

function resolveJunctionBadgeDistances(
  junctionPin: string,
  parts: Piece[],
  wires: Wire[],
  excludeWireKey: string | undefined,
  aliases: ReadonlyMap<string, string>
): Map<string, number> {
  const partMap = new Map(parts.map((p) => [p.id, p]))
  const adj = new Map<string, string[]>()
  for (const [a, b] of wires) {
    if (excludeWireKey && pairKey(a, b) === excludeWireKey) {
      continue
    }
    const listA = adj.get(a)
    if (listA) {
      listA.push(b)
    } else {
      adj.set(a, [b])
    }
    const listB = adj.get(b)
    if (listB) {
      listB.push(a)
    } else {
      adj.set(b, [a])
    }
  }
  const visited = new Set<string>([junctionPin])
  const queue: { pin: string; dist: number }[] = [{ pin: junctionPin, dist: 0 }]
  const badges = new Map<string, number>()
  for (const { pin, dist } of queue) {
    for (const next of adj.get(pin) ?? []) {
      if (visited.has(next)) {
        continue
      }
      visited.add(next)
      if (isJunctionPin(next, partMap)) {
        queue.push({ pin: next, dist: dist + 1 })
        continue
      }
      const nextPart = partMap.get(pinId(next))
      if (!nextPart) {
        continue
      }
      const label = pinBadge(next, nextPart, undefined, aliases.get(nextPart.id)).text || next
      const prevDist = badges.get(label)
      if (prevDist === undefined || dist + 1 < prevDist) {
        badges.set(label, dist + 1)
      }
    }
  }
  return badges
}

function sortBadgeEntries(entries: Iterable<[string, number]>): string[] {
  return [...entries]
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0], 'en', { numeric: true }))
    .map(([label]) => label)
}

function formatBadgeList(badges: string[]): string {
  if (!badges.length) {
    return '支路接点'
  }
  return badges.length <= 3 ? badges.join('、') : `${badges.slice(0, 3).join('、')} 等`
}

export function resolveJunctionTerminalBadges(
  junctionPin: string,
  parts: Piece[],
  wires: Wire[],
  excludeWireKey?: string,
  aliases = partDisplayAliases(parts)
): string[] {
  return sortBadgeEntries(
    resolveJunctionBadgeDistances(junctionPin, parts, wires, excludeWireKey, aliases)
  )
}

export function resolveWireEndpointLabels(
  from: string,
  to: string,
  parts: Piece[],
  wires: Wire[],
  aliases = partDisplayAliases(parts)
): [string, string] {
  const partMap = new Map(parts.map((p) => [p.id, p]))
  const excludeKey = pairKey(from, to)
  const fromJunction = isJunctionPin(from, partMap)
  const toJunction = isJunctionPin(to, partMap)

  if (fromJunction && toJunction) {
    const distA = resolveJunctionBadgeDistances(from, parts, wires, excludeKey, aliases)
    const distB = resolveJunctionBadgeDistances(to, parts, wires, excludeKey, aliases)
    const onlyA: [string, number][] = []
    const onlyB: [string, number][] = []
    for (const [label, dA] of distA) {
      const dB = distB.get(label)
      if (dB === undefined || dA <= dB) {
        onlyA.push([label, dA])
      }
    }
    for (const [label, dB] of distB) {
      const dA = distA.get(label)
      if (dA === undefined || dB <= dA) {
        onlyB.push([label, dB])
      }
    }
    const labelsA = sortBadgeEntries(onlyA.length ? onlyA : distA)
    const labelsB = sortBadgeEntries(onlyB.length ? onlyB : distB)
    return [formatBadgeList(labelsA), formatBadgeList(labelsB)]
  }

  const labelFor = (pin: string, isJunc: boolean): string => {
    if (isJunc) {
      return formatBadgeList(resolveJunctionTerminalBadges(pin, parts, wires, excludeKey, aliases))
    }
    const part = partMap.get(pinId(pin))
    if (!part) {
      return pin
    }
    return pinBadge(pin, part, undefined, aliases.get(part.id)).text || pin
  }

  return [labelFor(from, fromJunction), labelFor(to, toJunction)]
}

export function formatPinShort(pin: string, parts: Piece[], wires?: Wire[]): string {
  const dot = pin.indexOf('.')
  if (dot < 0) {
    return pin
  }
  const id = pin.slice(0, dot)
  const part = parts.find((p) => p.id === id)
  if (!part) {
    if (/^J/i.test(id)) {
      return wires ? formatBadgeList(resolveJunctionTerminalBadges(pin, parts, wires)) : '支路接点'
    }
    return pin
  }
  if (part.kind === 'junction') {
    return wires ? formatBadgeList(resolveJunctionTerminalBadges(pin, parts, wires)) : '支路接点'
  }
  return pinBadge(pin, part, undefined, partDisplayAliases(parts).get(id)).text || pin
}

export function formatPinFriendly(pin: string, parts: Piece[], wires?: Wire[]): string {
  const dot = pin.indexOf('.')
  if (dot < 0) {
    return pin
  }
  const id = pin.slice(0, dot)
  const port = pin.slice(dot + 1)
  const part = parts.find((p) => p.id === id)
  if (!part) {
    if (/^J/i.test(id)) {
      const badges = wires ? resolveJunctionTerminalBadges(pin, parts, wires) : []
      return badges.length ? `${formatBadgeList(badges)} 公共接点` : '支路接点'
    }
    return pin
  }
  if (part.kind === 'junction') {
    const badges = wires ? resolveJunctionTerminalBadges(pin, parts, wires) : []
    return badges.length ? `${formatBadgeList(badges)} 公共接点` : '支路接点'
  }
  const displayId = partDisplayAliases(parts).get(id) ?? id
  const baseName = part.name.includes(id) ? part.name.replace(id, displayId) : `${part.name} ${displayId}`
  const badge = pinBadge(pin, part, undefined, displayId).text

  if (part.kind === 'cell' || part.kind === 'diode' || part.kind === 'led') {
    return `${baseName}（${badge} ${port === 'a' ? '正极' : '负极'}）`
  }
  if (part.kind === 'ammeter' || part.kind === 'voltmeter' || part.kind === 'galvanometer') {
    return `${baseName}（${badge} ${port === 'a' ? '正接线柱' : '负接线柱'}）`
  }
  if (part.kind === 'rheostat') {
    const detail =
      ({
        a: '左下电阻丝端',
        b: '右下电阻丝端',
        c: '左上滑杆端',
        d: '右上滑杆端',
      } as Record<string, string>)[port] ?? `${port.toUpperCase()} 端`
    return `${baseName}（${badge} ${detail}）`
  }
  return `${baseName}（${badge} 接线柱）`
}
