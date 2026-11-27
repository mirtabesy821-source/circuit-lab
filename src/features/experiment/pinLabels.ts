import type { Point } from './board.js'
import type { Piece } from './editorGraph.js'
import { portsFor } from './teachingParts.js'

export function partShortPrefix(part: Piece): string {
  if (part.id.startsWith('load-')) {
    return part.name.slice(0, 1) || part.id
  }
  return part.id
}

export function pinBadge(
  pin: string,
  part: Piece,
  offset?: Point
): { text: string; polarity?: 'pos' | 'neg' } {
  const dot = pin.indexOf('.')
  const port = dot >= 0 ? pin.slice(dot + 1) : ''
  const portIndex = 'abcde'.indexOf(port)
  const pt =
    offset ??
    portsFor(part.kind, part.rotation, part.flipped)[Math.max(0, portIndex)] ?? { x: 0, y: 0 }
  const prefix = partShortPrefix(part)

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

export function formatPinShort(pin: string, parts: Piece[]): string {
  const dot = pin.indexOf('.')
  if (dot < 0) {
    return pin
  }
  const id = pin.slice(0, dot)
  const part = parts.find((p) => p.id === id)
  if (!part) {
    return pin
  }
  if (part.kind === 'junction') {
    return `接线点 ${part.id}`
  }
  return pinBadge(pin, part).text || pin
}

export function formatPinFriendly(pin: string, parts: Piece[]): string {
  const dot = pin.indexOf('.')
  if (dot < 0) {
    return pin
  }
  const id = pin.slice(0, dot)
  const port = pin.slice(dot + 1)
  const part = parts.find((p) => p.id === id)
  if (!part) {
    return pin
  }
  if (part.kind === 'junction') {
    return `接线点 ${part.id}`
  }
  const baseName = part.name.includes(part.id) ? part.name : `${part.name} ${part.id}`
  const badge = pinBadge(pin, part).text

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
