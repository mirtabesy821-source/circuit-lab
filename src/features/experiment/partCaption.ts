import { isSupply, partDisplayAliases, type Piece } from './editorGraph.js'
import { applianceNames } from './contract.js'
import { displayPartName, usesBenchSupply } from './partParams.js'

export type Caption = {
  title: string
  description: string
  withState: boolean
  x: number
  y: number
  fontSize: number
  maxWidth: number
  textbook: boolean
}
type View = 'physical' | 'schematic'
export type PartCaptions = Partial<Record<View, Caption>>

function textWidth(text: string, size: number) {
  let width = 0
  for (const c of text) {
    if (/^[\u2e80-\uffff]$/u.test(c)) {
      width += size
    } else {
      width += size * (/[₀-₉ .·il1]/u.test(c) ? 0.39 : 0.68)
    }
  }
  return width
}

export function captionText(caption: Caption, state: string) {
  const { title, fontSize, maxWidth } = caption
  const suffix = caption.withState && state ? ' · ' + state : ''
  let text = caption.description + suffix
  if (textWidth(text, fontSize) > maxWidth) {
    text = title + suffix
  }
  if (textWidth(text, fontSize) > maxWidth) {
    text = title
  }
  if (textWidth(text, fontSize) > maxWidth) {
    let prefix = ''
    for (const ch of title) {
      if (textWidth(prefix + ch + '…', fontSize) > maxWidth) {
        break
      }
      prefix += ch
    }
    text = prefix + '…'
  }
  return { text, width: Math.min(maxWidth, textWidth(text, fontSize)) }
}

export function captionBounds(c: Caption) {
  return {
    left: c.x - c.maxWidth / 2 - 2,
    right: c.x + c.maxWidth / 2 + 2,
    top: c.y - c.fontSize,
    bottom: c.y + 4,
  }
}

export function planPartCaptions(parts: Piece[], width: number) {
  const aliases = partDisplayAliases(parts)
  const counts = new Map<Piece['kind'], number>()
  for (const p of parts) {
    counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1)
  }
  const measurement = counts.has('ammeter') && counts.has('voltmeter') && counts.has('resistor')
  const labels = new Map<string, PartCaptions>()
  for (const view of ['physical', 'schematic'] as const) {
    const physical = view === 'physical'
    const row: { id: string; caption: Caption }[] = []
    for (const p of parts) {
      if (
        p.kind === 'junction' ||
        (!p.auxiliary &&
          !physical &&
          measurement &&
          counts.get(p.kind) === 1 &&
          ['ammeter', 'voltmeter'].includes(p.kind))
      ) {
        continue
      }
      const symbol = (aliases.get(p.id) ?? p.id).replace(/\d/g, (n) => '₀₁₂₃₄₅₆₇₈₉'[Number(n)])
      const title = p.auxiliary
        ? p.name
        : !physical && p.kind === 'cell' && p.name === '电池' && !usesBenchSupply(p, parts)
          ? symbol
          : isSupply(p) || (physical && Object.hasOwn(applianceNames, p.kind))
            ? displayPartName(p, parts)
            : symbol
      const description = p.auxiliary
        ? p.name
        : !physical || isSupply(p) || title === p.name
          ? title
          : p.name.includes(p.id)
            ? p.name.replace(p.id, symbol)
            : p.name + ' ' + symbol
      const fontSize = physical ? 13 : 14
      const withState = !p.auxiliary && physical && !isSupply(p) && p.kind !== 'earth'
      const reserve = !withState
        ? ''
        : p.kind === 'capacitor'
          ? ' · 直流稳态隔断'
          : ['ammeter', 'voltmeter', 'galvanometer'].includes(p.kind)
            ? ' · 反向偏转'
            : ' · 已取下'
      const maxWidth = Math.min(textWidth(title + reserve, fontSize), 124, width - 6)
      const textbook = !physical && measurement && (p.kind === 'resistor' || p.kind === 'switch')
      let x = p.x
      if (p.rotation) {
        x += (p.x + 34 + maxWidth <= width ? 1 : -1) * (34 + maxWidth / 2)
      }
      row.push({
        id: p.id,
        caption: {
          title,
          description,
          withState,
          x,
          y: p.y + (p.rotation ? 5 : p.kind === 'voltmeter' ? -33 : textbook ? 24 : 42),
          fontSize,
          maxWidth,
          textbook,
        },
      })
    }
    for (const { id, caption } of row) {
      let left = 3,
        right = width - 3
      for (const other of row) {
        const { x, y } = other.caption
        if (other.id === id || Math.abs(y - caption.y) > 18) {
          continue
        }
        const middle = (caption.x + x) / 2
        if (x < caption.x) {
          left = Math.max(left, middle + 3)
        } else if (x > caption.x) {
          right = Math.min(right, middle - 3)
        }
      }
      const maxWidth = Math.max(1, Math.min(caption.maxWidth, right - left))
      const x = Math.min(right - maxWidth / 2, Math.max(left + maxWidth / 2, caption.x))
      const pair = labels.get(id) ?? {}
      pair[view] = { ...caption, x, maxWidth }
      labels.set(id, pair)
    }
  }
  return { labels, measurement }
}
