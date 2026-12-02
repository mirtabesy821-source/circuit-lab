import {
  applyEdits,
  emptyGraph,
  partNames,
  terminals,
  type CircuitGraph,
  type Edit,
  type Kind,
  type Piece,
} from './editorGraph.js'
import { portsFor } from './teachingParts.js'
import { layoutTextbookCircuit } from './textbookLayout.js'
import { tracePrintedCircuit } from './printedWires.js'
import type { PrintedLayout } from './printedLayout.js'

const roles: Partial<Record<Kind, Record<string, string>>> = {
  rheostat: { fixedA: 'a', fixedB: 'b', wiper: 'c' },
  changeover: { common: 'a', throwB: 'b', throwC: 'c' },
  transformer: { primary1: 'a', primary2: 'b', secondary1: 'c', secondary2: 'd' },
  relay: { coil1: 'a', coil2: 'b', common: 'c', contactD: 'd', contactE: 'e' },
}

export const terminalFields = {
  components: {
    type: 'array',
    description:
      '端子组接线模式的元件。复原用户上传或手绘原图排布时优先使用：按原图从上到下设置 row（0, 1, 2...），每行从左到右列出元件，平台自动对齐外侧母线、接点与上下跨线走廊，无需手算坐标。',
    items: {
      type: 'object',
      required: ['id', 'kind'],
      properties: {
        id: { type: 'string' },
        kind: { type: 'string', enum: Object.keys(partNames) },
        name: { type: 'string' },
        params: { type: 'object' },
        closed: { type: 'boolean' },
        setting: { type: 'integer' },
        flipped: { type: 'boolean', description: '可选：是否水平翻转（如电源正极朝右时传 true）' },
        rotation: { type: 'integer', enum: [270], description: '可选：竖放元件时传 270' },
        row: {
          type: 'integer',
          minimum: 0,
          maximum: 15,
          description: '原图排布行序（0 最上方，依次 1, 2...；复原上传原图时务必填写以保留原排布）',
        },
        col: {
          type: 'integer',
          minimum: 0,
          maximum: 15,
          description: '可选：原图网格列序（从 0 自左向右）。当各行元件数量不等或有竖放元件需要与上下行左/右对齐时填写，同一行内从左到右递增。',
        },
      },
    },
  },
  nets: {
    type: 'array',
    items: { type: 'array', minItems: 2, items: { type: 'string' } },
    description:
      '每组为直接由导线连接的接线柱。用 元件ID.a/b/c/d/e 或角色。变阻器 fixedA、fixedB、wiper（c、d 均接滑片）；双掷 common、throwB、throwC；变压器 primary1/2、secondary1/2；继电器 coil1/2、common、contactD/E。每个物理端子最多出现一次，悬空端省略。',
  },
  bridges: {
    type: 'array', maxItems: 180,
    description: '按原图指定同行跨线走向。row 是被跨过的元件行，pin 是该导线所在节点的任一物理端子，above/below 表示从该行上方/下方绕行。只登记能凭行号和节点唯一确定的跨线。',
    items: {
      type: 'object', required: ['row', 'pin', 'side'],
      properties: {
        row: { type: 'integer', minimum: 0, maximum: 15 },
        pin: { type: 'string' },
        side: { type: 'string', enum: ['above', 'below'] },
        heightRatio: { type: 'number', description: '可选：横跨线与灯泡排的垂直距离除以相邻灯泡的水平中心距。' },
      },
    },
  },
  testPoints: {
    type: 'array',
    maxItems: 12,
    description: '可选：原图导线或端头上标出的具名测试点/活动触头（如试触法的 a、b、c），填 { label, pin }，pin 为对应元件端子（如 Rx.b、A.b、V.b）。',
    items: {
      type: 'object',
      required: ['label', 'pin'],
      properties: {
        label: { type: 'string' },
        pin: { type: 'string' },
      },
    },
  },
}

export function terminalNames(parts: Piece[]) {
  const names = new Map<string, string>()
  for (const p of parts) {
    for (const pin of terminals(p)) {
      names.set(pin, pin)
    }
    for (const [role, letter] of Object.entries(roles[p.kind] ?? {})) {
      names.set(p.id + '.' + role, p.id + '.' + letter)
    }
  }
  return names
}

type RawComponent = {
  id: string
  kind: Kind
  name?: string
  params?: Record<string, unknown>
  closed?: boolean
  setting?: number
  flipped?: boolean
  rotation?: 270
  row?: number
  col?: number
}

type Placement = { row: number; col: number; rowLen: number }
type PinInfo = { x: number; y: number; side: number; vertDir: number; row: number; col: number; rowLen: number }
type Anchor = { pin: string; x: number; y: number; row: number; col: number; rowLen: number; side: number; vertDir: number; isRail?: boolean; isBus?: boolean }
type BridgeSide = 'above' | 'below'
type BridgeHint = { row: number; netIdx: number; pin: string; side: BridgeSide; heightRatio?: number }
type TestPointHint = { label: string; pin: string }
type BridgeTask = { netIdx: number; row: number; a: Anchor; b: Anchor; minX: number; maxX: number; side?: BridgeSide; preferredSide?: BridgeSide; heightRatio?: number }
type RailSegment = { netIdx: number; x: number; points: { y: number; pin: string }[] }

function pinOwnerId(pin: string): string {
  const dot = pin.indexOf('.')
  return dot >= 0 ? pin.slice(0, dot) : pin
}

function createDisjointSet(size: number) {
  const parent = Array.from({ length: size }, (_, i) => i)
  const find = (i: number): number => {
    if (parent[i] === undefined) {
      parent[i] = i
    }
    while (parent[i] !== i) {
      const p = parent[i]
      if (parent[p] === undefined) {
        parent[p] = p
      }
      parent[i] = parent[p]
      i = parent[i]
    }
    return i
  }
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) {
      parent[rb] = ra
      return true
    }
    return false
  }
  return { find, union }
}

/** Pre-scan nets for same-row bypass jumps so row spacing leaves room for upper/lower corridors. */
function computeExplicitRowYs(
  lines: RawComponent[][],
  parsedNets: string[][],
  placement: Map<string, Placement>,
  orientations: Map<string, { rotation?: 270; flipped?: boolean }>,
  hints: BridgeHint[]
): number[] {
  const rowJumps = lines.map(() => [] as { minCol: number; maxCol: number; netIdx: number }[])

  const pinSideOnRow = (pin: string): number => {
    const id = pinOwnerId(pin)
    const info = orientations.get(id)
    const letter = pin.slice(id.length + 1)
    const portIdx = Math.max(0, letter.charCodeAt(0) - 97)
    const item = lines.flat().find((c) => c.id === id)
    if (!item) {
      return 0
    }
    const ports = portsFor(item.kind, info?.rotation, info?.flipped)
    return Math.sign(ports[portIdx]?.x ?? 0)
  }

  for (const [netIdx, pins] of parsedNets.entries()) {
    const byRow = new Map<number, { col: number; side: number }[]>()
    for (const pin of pins) {
      const ownerId = pinOwnerId(pin)
      if (orientations.get(ownerId)?.rotation === 270) {
        continue
      }
      const place = placement.get(ownerId)
      if (!place) {
        continue
      }
      const list = byRow.get(place.row) ?? []
      list.push({ col: place.col, side: pinSideOnRow(pin) })
      byRow.set(place.row, list)
    }
    for (const [r, entries] of byRow) {
      if (entries.length < 2) {
        continue
      }
      entries.sort((a, b) => a.col - b.col || a.side - b.side)
      const groups: { minCol: number; maxCol: number }[] = []
      for (let i = 0; i < entries.length; i++) {
        const cur = entries[i]
        const next = entries[i + 1]
        if (next && next.col === cur.col + 1 && cur.side > 0 && next.side < 0) {
          groups.push({ minCol: cur.col, maxCol: next.col })
          i++
        } else {
          groups.push({ minCol: cur.col, maxCol: cur.col })
        }
      }
      for (let i = 1; i < groups.length; i++) {
        rowJumps[r].push({ netIdx, minCol: groups[i - 1].maxCol, maxCol: groups[i].minCol })
      }
    }
  }

  const lanes = rowJumps.map((jumps, r) => {
    const prescribed = new Map(hints.filter(h => h.row === lines[r][0].row).map(h => [h.netIdx, h.side]))
    if (prescribed.size) {
      // Before actual tap/rail x positions are known, reserve space for overlapping spans.
      return {
        above: Math.min(8, jumps.filter(j => prescribed.get(j.netIdx) !== 'below').length),
        below: Math.min(8, jumps.filter(j => prescribed.get(j.netIdx) !== 'above').length),
      }
    }
    const overlap = jumps.some((a, i) => jumps.slice(i + 1).some(b => a.minCol <= b.maxCol && b.minCol <= a.maxCol))
    return { above: jumps.length ? 1 : 0, below: overlap ? 1 : 0 }
  })
  const clearance = (count: number) => count ? 40 + 24 * (count - 1) : 0
  const hasVertical = (row: RawComponent[]) => row.some((c) => c.rotation === 270)
  const firstY = lanes[0].above ? 76 + clearance(lanes[0].above) : 84
  const rowYs = [hasVertical(lines[0]) ? Math.max(firstY, 106) : firstY]
  for (let r = 1; r < lines.length; r++) {
    const baseGap = hasVertical(lines[r - 1]) && hasVertical(lines[r]) ? 148 : 116
    rowYs.push(rowYs[r - 1] + baseGap + clearance(lanes[r - 1].below) + clearance(lanes[r].above))
  }
  return rowYs
}

function readBridgeHints(raw: unknown, names: Map<string, string>, nets: string[][]): BridgeHint[] {
  if (raw === undefined) {
    return []
  }
  if (!Array.isArray(raw) || raw.length > 180) {
    throw new Error('跨线 bridges 需要至多 180 项')
  }
  return raw.map(hint => {
    if (!hint || !Number.isInteger(hint.row) || hint.row < 0 || hint.row > 15 ||
      (hint.side !== 'above' && hint.side !== 'below') || typeof hint.pin !== 'string') {
      throw new Error('跨线需要实际行号 row、端子 pin 和走向 above 或 below')
    }
    const pin = names.get(hint.pin)
    const netIdx = pin === undefined ? -1 : nets.findIndex(pins => pins.includes(pin))
    if (netIdx < 0) {
      throw new Error('跨线端子未连接到任何已登记节点：' + hint.pin)
    }
    const heightRatio = hint.heightRatio
    return { row: hint.row, pin: hint.pin, netIdx, side: hint.side,
      ...(typeof heightRatio === 'number' && heightRatio >= 0.06 && heightRatio <= 0.5 && { heightRatio }) }
  })
}

function readTestPoints(raw: unknown, names: Map<string, string>): TestPointHint[] {
  if (raw === undefined) {
    return []
  }
  if (!Array.isArray(raw) || raw.length > 12) {
    throw new Error('测试点 testPoints 最多登记 12 项')
  }
  return raw.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('每个 testPoints 项需要 label 与 pin')
    }
    const { label, pin: rawPin } = item as { label?: unknown; pin?: unknown }
    if (typeof label !== 'string' || !label.trim() || label.trim().length > 8 || typeof rawPin !== 'string') {
      throw new Error('测试点需要 1–8 个字符的 label 与有效端子 pin')
    }
    const pin = names.get(rawPin)
    if (!pin) {
      throw new Error('未知测试点端子 ' + rawPin)
    }
    return { label: label.trim(), pin }
  })
}

/** Validate and resolve all net terminal names into canonical pin IDs. */
function resolveNets(rawNets: unknown[], names: Map<string, string>): string[][] {
  const used = new Set<string>()
  return rawNets.map((group) => {
    if (!Array.isArray(group) || group.length < 2 || group.length > 180) {
      throw new Error('每组 nets 需要 2–180 个端子')
    }
    return group.map((value) => {
      if (typeof value !== 'string') {
        throw new Error('未知端子 ' + String(value))
      }
      const pin = names.get(value)
      if (!pin) {
        throw new Error('未知端子 ' + value)
      }
      if (used.has(pin)) {
        throw new Error('端子重复分组 ' + value + ' (' + pin + ')')
      }
      used.add(pin)
      return pin
    })
  })
}

export function composeTerminals(raw: Record<string, unknown>, title: string, printed?: PrintedLayout): CircuitGraph {
  if (
    !Array.isArray(raw.components) ||
    !raw.components.length ||
    raw.components.length > 80 ||
    !Array.isArray(raw.nets) ||
    raw.nets.length > 180
  ) {
    throw new Error('端子模式需要 1–80 个 components 和不超过 180 组 nets')
  }
  if (
    ['branches', 'trunk', 'voltmeters', 'railMeter', 'currentLabels', 'edits'].some(
      (key) => raw[key] !== undefined
    )
  ) {
    throw new Error('components+nets 与支路、干路、电表简写或 edits 不能混用')
  }
  const hasExplicitRows = raw.components.some(
    (item) => item && typeof item === 'object' && (item as RawComponent).row !== undefined
  )
  const rows = new Map<number, RawComponent[]>()
  for (const entry of raw.components) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof (entry as RawComponent).kind !== 'string' ||
      !Object.hasOwn(partNames, (entry as RawComponent).kind)
    ) {
      throw new Error('端子模式含未知元件类型')
    }
    const item = entry as RawComponent
    if (item.rotation !== undefined && (item.rotation !== 270 || item.kind === 'junction')) {
      throw new Error('元件旋转角度无效')
    }
    if (item.flipped !== undefined && typeof item.flipped !== 'boolean') {
      throw new Error('元件翻转标记无效')
    }
    if (item.col !== undefined && (!Number.isInteger(item.col) || item.col < 0 || item.col > 15)) {
      throw new Error('元件排版列必须为 0–15')
    }
    const defaultRow =
      item.kind === 'voltmeter'
        ? 0
        : ['switch', 'cell', 'ac'].includes(item.kind)
          ? 3
          : item.kind === 'rheostat'
            ? 2
            : 1
    const row = item.row === undefined ? defaultRow : item.row
    if (!Number.isInteger(row) || row < 0 || row > 15) {
      throw new Error('元件排版行必须为 0–15')
    }
    const members = rows.get(row) ?? []
    members.push(item)
    rows.set(row, members)
  }
  // Preserve input order on wide boards without placing parts beyond the editor boundary.
  const lines = Array.from(rows)
    .sort(([a], [b]) => a - b)
    .flatMap(([, line]) => {
      return Array.from({ length: Math.ceil(line.length / 12) }, (_, i) =>
        line.slice(i * 12, (i + 1) * 12)
      )
    })

  const placement = new Map<string, Placement>()
  const orientations = new Map<string, { rotation?: 270; flipped?: boolean }>()
  const gridCols = new Map<string, number>()
  const hasExplicitCols = hasExplicitRows && lines.some((row) => row.some((item) => item.col !== undefined))
  lines.forEach((row, r) => {
    const rowHasCols = row.some((item) => item.col !== undefined)
    let prevCol: number | undefined
    row.forEach((item, i) => {
      placement.set(item.id, { row: r, col: i, rowLen: row.length })
      orientations.set(item.id, { rotation: item.rotation, flipped: item.flipped })
      if (rowHasCols) {
        if (item.col !== undefined && prevCol !== undefined && item.col <= prevCol) {
          throw new Error('同一行元件的 col 必须从左到右严格递增')
        }
        const resolved = prevCol === undefined ? (item.col ?? 0) : (item.col ?? prevCol + 1)
        prevCol = resolved
        gridCols.set(item.id, resolved)
      }
    })
  })

  // Pre-build unpositioned pieces just to validate/resolve terminal names before computing row heights.
  const preEdits: Edit[] = lines.flat().map((item) => ({
    op: 'add',
    id: item.id,
    kind: item.kind,
    x: 0,
    y: 0,
    ...(item.rotation ? { rotation: 270 as const } : {}),
    ...(item.flipped ? { flipped: true } : {}),
  }))
  const preGraph = applyEdits({ ...emptyGraph(), title }, preEdits)
  const names = terminalNames(preGraph.parts)
  const parsedNets = resolveNets(raw.nets, names)
  const hints = readBridgeHints(raw.bridges, names, parsedNets)
  const testPointHints = readTestPoints(raw.testPoints, names)
  if (hints.length && !lines.every(line => line.every(item => item.row !== undefined))) {
    throw new Error('指定跨线时需要登记每个元件的原图行号')
  }

  const rowYs = hasExplicitRows
    ? computeExplicitRowYs(lines, parsedNets, placement, orientations, hints)
    : lines.map((_, r) => 84 + r * 116)

  const columnPitch = 144
  const maxGridCols = hasExplicitCols
    ? Math.max(...lines.map((row) => row.length), ...Array.from(gridCols.values(), (c) => c + 1))
    : Math.max(...lines.map((row) => row.length))
  const width = Math.max(460, maxGridCols * columnPitch + 104)
  const partX = new Map<string, number>()
  for (const row of lines) {
    row.forEach((item, col) => {
      const explicitCol = gridCols.get(item.id)
      const x = explicitCol !== undefined
        ? Math.round(width / 2 + (explicitCol - (maxGridCols - 1) / 2) * columnPitch)
        : Math.round(width / 2 + (col - (row.length - 1) / 2) * columnPitch)
      partX.set(item.id, x)
    })
  }
  // Safe implicit X-alignment fallback when vertical branch rows border a shorter horizontal row without col.
  if (hasExplicitRows && !hasExplicitCols) {
    const netByPin = new Map<string, number>()
    parsedNets.forEach((pins, idx) => {
      for (const pin of pins) {
        netByPin.set(pin, idx)
      }
    })
    const partById = new Map(lines.flat().map((item) => [item.id, item]))
    for (let r = 0; r < lines.length; r++) {
      const row = lines[r]
      if (row.some((item) => item.rotation === 270)) {
        continue
      }
      const adjRows = [r - 1, r + 1].filter((ar) => ar >= 0 && ar < lines.length && lines[ar].some((c) => c.rotation === 270))
      if (!adjRows.length) {
        continue
      }
      const proposed = row.map((item) => {
        const curX = partX.get(item.id) ?? Math.round(width / 2)
        const ports = portsFor(item.kind, item.rotation, item.flipped)
        const itemNets = { left: new Set<number>(), right: new Set<number>() }
        ports.forEach((port, idx) => {
          if (port.y !== 0) {
            return
          }
          const pin = `${item.id}.${String.fromCharCode(97 + idx)}`
          const netIdx = netByPin.get(pin)
          if (netIdx === undefined) {
            return
          }
          if (port.x < 0) {
            itemNets.left.add(netIdx)
          } else if (port.x > 0) {
            itemNets.right.add(netIdx)
          }
        })
        const leftCandidates: number[] = []
        const rightCandidates: number[] = []
        for (const ar of adjRows) {
          for (const adjItem of lines[ar]) {
            if (adjItem.rotation !== 270) {
              continue
            }
            const adjX = partX.get(adjItem.id)
            if (adjX === undefined) {
              continue
            }
            const adjPorts = portsFor(adjItem.kind, adjItem.rotation, adjItem.flipped)
            adjPorts.forEach((port, idx) => {
              const adjPin = `${adjItem.id}.${String.fromCharCode(97 + idx)}`
              const netIdx = netByPin.get(adjPin)
              if (netIdx === undefined) {
                return
              }
              const xPos = adjX + port.x
              if (itemNets.left.has(netIdx)) {
                leftCandidates.push(xPos)
              }
              if (itemNets.right.has(netIdx)) {
                rightCandidates.push(xPos)
              }
            })
          }
        }
        if (leftCandidates.length && rightCandidates.length) {
          const leftX = Math.max(...leftCandidates)
          const rightX = Math.min(...rightCandidates)
          if (rightX - leftX >= 100) {
            return Math.round((leftX + rightX) / 2)
          }
        }
        return curX
      })
      const validOrder = proposed.every((x, i) => i === 0 || x - proposed[i - 1] >= 110)
      if (validOrder && proposed.some((x, i) => x !== partX.get(row[i].id) && partById.has(row[i].id))) {
        row.forEach((item, i) => {
          partX.set(item.id, proposed[i])
        })
      }
    }
  }
  const leftEdgeXs: number[] = []
  const rightEdgeXs: number[] = []
  for (const row of lines) {
    row.forEach((item, col) => {
      const x = partX.get(item.id) ?? Math.round(width / 2)
      for (const offset of portsFor(item.kind, item.rotation, item.flipped)) {
        const side = Math.sign(offset.x)
        if (col === 0 && side < 0) {
          leftEdgeXs.push(x + offset.x)
        }
        if (col === row.length - 1 && side > 0) {
          rightEdgeXs.push(x + offset.x)
        }
      }
    })
  }
  const leftRailX = leftEdgeXs.length ? Math.max(26, Math.round(Math.min(...leftEdgeXs) - 46)) : 34
  const rightRailX = rightEdgeXs.length
    ? Math.round(Math.max(...rightEdgeXs) + 46)
    : width - 34
  // A coarse photo grid may put an outside vertical part in the same column as the
  // first horizontal device. Leave room for its terminal on a continuous return rail.
  if (hasExplicitRows) {
    const netAt = new Map(parsedNets.flatMap((pins, idx) => pins.map(pin => [pin, idx] as const)))
    for (const [r, row] of lines.entries()) {
      for (const side of [-1, 1] as const) {
        const edge = (items: RawComponent[]) => items[side < 0 ? 0 : items.length - 1]
        const vertical = edge(row)
        if (vertical.rotation !== 270 || row.length < 2) {
          continue
        }
        for (const [i, port] of portsFor(vertical.kind, vertical.rotation, vertical.flipped).entries()) {
          const direction = Math.sign(port.y)
          const net = netAt.get(vertical.id + '.' + String.fromCharCode(97 + i))
          if (!direction || net === undefined) {
            continue
          }
          let span = 0, clearance = Infinity
          for (let k = r + direction; k >= 0 && k < lines.length; k += direction) {
            const part = edge(lines[k])
            const pin = portsFor(part.kind, part.rotation, part.flipped).findIndex((p, j) =>
              !p.y && Math.sign(p.x) === side && netAt.get(part.id + '.' + String.fromCharCode(97 + j)) === net)
            if (pin < 0) {
              break
            }
            span++
            clearance = Math.min(clearance, ((partX.get(vertical.id) as number) - (partX.get(part.id) as number)) * side)
          }
          if (span >= 2 && clearance < 42) {
            partX.set(vertical.id, side < 0 ? leftRailX : rightRailX)
          }
        }
      }
      // A vertical tap on the right (left) lead must clear the symbol above and below it,
      // even when the photo transcription assigns both symbols the same column.
      for (let k = 1; k < row.length - 1; k++) {
        const branch = row[k]
        if (branch.rotation !== 270) {
          continue
        }
        let left = partX.get(row[k - 1].id) as number
        let right = partX.get(row[k + 1].id) as number
        const x = partX.get(branch.id) as number
        for (const [i, port] of portsFor(branch.kind, branch.rotation, branch.flipped).entries()) {
          const adjacent = lines[r + Math.sign(port.y)]
          const net = netAt.get(branch.id + '.' + String.fromCharCode(97 + i))
          if (!port.y || !adjacent || net === undefined) {
            continue
          }
          for (const item of adjacent) {
            const origin = partX.get(item.id) as number
            for (const [j, lead] of portsFor(item.kind, item.rotation, item.flipped).entries()) {
              if (lead.y || netAt.get(item.id + '.' + String.fromCharCode(97 + j)) !== net) {
                continue
              }
              if (lead.x > 0) {
                left = Math.max(left, origin)
              } else if (lead.x < 0) {
                right = Math.min(right, origin)
              }
            }
          }
        }
        if (right - left >= 100 && (x - left < 45 || right - x < 45)) {
          partX.set(branch.id, Math.round((left + right) / 2))
        }
      }
    }
  }
  const loopWidth = Math.max(240, rightRailX - leftRailX)
  const ratio = raw.rowGapRatio
  const twoPhotoRows =
    hasExplicitRows &&
    lines.length === 2 &&
    rows.size === 2 &&
    lines.some((row) => row.some((part) => part.kind === 'lamp'))
  if (twoPhotoRows && typeof ratio === 'number' && ratio >= 0.2 && ratio <= 1.2) {
    // Keep the clearance reserved for wiring even if the photo packs its rows closer.
    rowYs[1] = Math.max(rowYs[1], rowYs[0] + Math.min(260, Math.round(ratio * loopWidth)))
  }
  const edits: Edit[] = []
  lines.forEach((row, r) => {
    row.forEach((item) => {
      const x = partX.get(item.id) ?? Math.round(width / 2)
      edits.push({
        op: 'add',
        id: item.id,
        kind: item.kind,
        name: item.name,
        params: item.params as Edit extends { op: 'add'; params?: infer P } ? P : never,
        x,
        y: rowYs[r],
        ...(item.rotation ? { rotation: 270 as const } : {}),
        ...(item.flipped ? { flipped: true } : {}),
      })
      if (item.setting !== undefined) {
        edits.push({ op: 'adjust', id: item.id, value: item.setting })
      }
      if (item.closed !== undefined) {
        edits.push({ op: 'set', id: item.id, closed: item.closed })
      }
    })
  })
  const graph = applyEdits({ ...emptyGraph(), title }, edits)
  const positions: Record<string, PinInfo> = Object.fromEntries(
    graph.parts.flatMap((p) => {
      const place = placement.get(p.id) ?? { row: 0, col: 0, rowLen: 1 }
      return terminals(p).map((pin, i) => {
        const offset = portsFor(p.kind, p.rotation, p.flipped)[i]
        return [
          pin,
          {
            x: p.x + offset.x,
            y: p.y + offset.y,
            side: Math.sign(offset.x),
            vertDir: p.rotation === 270 ? Math.sign(offset.y) : 0,
            row: place.row,
            col: place.col,
            rowLen: place.rowLen,
          },
        ] as const
      })
    })
  )

  if (printed) {
    const opticalHints = hints.map(h => ({ ...h, pin: names.get(h.pin) ?? h.pin }))
    const traced = tracePrintedCircuit(graph, parsedNets, printed, opticalHints)
    if (traced) {
      return applyTestPointLabels(traced, testPointHints, positions)
    }
  }
  const wiring: Edit[] = []
  const partIds = new Set(graph.parts.map((p) => p.id))
  const junctionCoords = new Set<string>()
  const hasJunctionAt = (x: number, y: number) => junctionCoords.has(`${x},${y}`)
  let serial = 0
  const nextJunctionId = () => {
    let id: string
    do {
      id = 'Jnet' + ++serial
    } while (partIds.has(id))
    partIds.add(id)
    return id
  }
  const addJunction = (x: number, y: number): string | undefined => {
    if (partIds.size >= 80) {
      return undefined
    }
    const id = nextJunctionId()
    junctionCoords.add(`${x},${y}`)
    wiring.push({ op: 'add', kind: 'junction', id, x, y })
    return id + '.a'
  }
  const connect = (from: string, to: string) => wiring.push({ op: 'connect', from, to })

  if (!hasExplicitRows) {
    for (const pins of parsedNets) {
      const points = pins.map((pin) => positions[pin])
      const side = points[0].side
      // A shared outward rail gives three or more aligned terminals explicit branch dots.
      if (
        pins.length > 2 &&
        side &&
        points.every((p) => p.side === side && p.x === points[0].x) &&
        new Set(points.map((p) => p.y)).size === pins.length &&
        partIds.size + pins.length <= 80
      ) {
        let previous: string | undefined
        for (const pin of [...pins].sort((a, b) => positions[a].y - positions[b].y)) {
          const jPin = addJunction(positions[pin].x + side * 70, positions[pin].y)
          if (!jPin) {
            break
          }
          connect(pin, jPin)
          if (previous) {
            connect(previous, jPin)
          }
          previous = jPin
        }
      } else {
        // Connect each terminal to its nearest already connected terminal without changing the net.
        const linked = [pins[0]]
        for (const pin of pins.slice(1)) {
          const p = positions[pin]
          const distance = (a: string) =>
            Math.abs(p.x - positions[a].x) + Math.abs(p.y - positions[a].y)
          const nearest = linked.reduce((a, b) => (distance(a) <= distance(b) ? a : b))
          connect(nearest, pin)
          linked.push(pin)
        }
      }
    }
    const built = { ...applyEdits(graph, wiring), changes: undefined }
    return layoutTextbookCircuit(built)
  }

  // Explicit row mode: preserve visual rows and route outer rails + horizontal buses + zero-crossing bypass corridors.
  const netStates: { anchors: Anchor[]; uf: ReturnType<typeof createDisjointSet> }[] = []
  const bridgesByRow = new Map<number, BridgeTask[]>()
  const railSegments: RailSegment[] = []
  const rowPartsByRow = lines.map((row) =>
    row.map((item) => ({ id: item.id, x: partX.get(item.id) ?? Math.round(width / 2) }))
  )

  for (const [netIdx, pins] of parsedNets.entries()) {
    const rawAnchors: Anchor[] = pins.map((pin) => {
      const info = positions[pin]
      return { pin, ...info }
    })
    // Parallel upright branches terminate on one horizontal conductor, even when
    // a series device makes the terminal heights in adjacent columns different.
    const uprights = rawAnchors.filter(a => a.vertDir && !a.side)
    const lateral = rawAnchors.filter(a => a.side && !a.vertDir)
    if (uprights.length >= 3 && uprights.length + lateral.length === pins.length && lateral.length <= 1 &&
        uprights.every(a => a.vertDir === uprights[0].vertDir) &&
        new Set(rawAnchors.map(a => a.x)).size === pins.length && partIds.size + uprights.length <= 80 &&
        !hints.some(h => h.netIdx === netIdx)) {
      const dir = uprights[0].vertDir
      const busY = lateral[0]?.y ?? (dir < 0 ? Math.min(...uprights.map(a => a.y)) - 24 : Math.max(...uprights.map(a => a.y)) + 24)
      const xs = rawAnchors.map(a => a.x)
      const clear = busY >= 22 && uprights.every(a => (busY - a.y) * dir >= 12 &&
        !hasJunctionAt(a.x, busY) && graph.parts.every(p => Math.abs(p.x - a.x) > 40 ||
          p.y <= Math.min(a.y, busY) || p.y >= Math.max(a.y, busY))) &&
        lateral.every(a => uprights.every(v => (v.x - a.x) * a.side > 0)) &&
        graph.parts.every(p => p.x <= Math.min(...xs) || p.x >= Math.max(...xs) || Math.abs(p.y - busY) > 35)
      if (clear) {
        const taps = rawAnchors.sort((a, b) => a.x - b.x).map(a => {
          if (!a.vertDir) {
            return a.pin
          }
          const pin = addJunction(a.x, busY) as string
          connect(a.pin, pin)
          return pin
        })
        for (let i = 1; i < taps.length; i++) {
          connect(taps[i - 1], taps[i])
        }
        continue
      }
    }

    // Step A: merge adjacent horizontal pairs on the same row into direct links or tap dots.
    const merged: Anchor[] = []
    const byRow = new Map<number, Anchor[]>()
    for (const anchor of rawAnchors) {
      const list = byRow.get(anchor.row) ?? []
      list.push(anchor)
      byRow.set(anchor.row, list)
    }
    for (const [r, rowAnchors] of byRow) {
      rowAnchors.sort((a, b) => a.x - b.x || a.col - b.col)
      for (let i = 0; i < rowAnchors.length; i++) {
        const cur = rowAnchors[i]
        const next = rowAnchors[i + 1]
        if (next && next.col === cur.col + 1 && cur.side > 0 && next.side < 0) {
          if (pins.length === 2) {
            connect(cur.pin, next.pin)
            merged.push(cur)
          } else {
            const tapPin = addJunction(Math.round((cur.x + next.x) / 2), rowYs[r])
            if (tapPin) {
              connect(cur.pin, tapPin)
              connect(tapPin, next.pin)
              merged.push({
                pin: tapPin,
                x: Math.round((cur.x + next.x) / 2),
                y: rowYs[r],
                row: r,
                col: cur.col,
                rowLen: cur.rowLen,
                side: 0,
                vertDir: 0,
              })
            } else {
              connect(cur.pin, next.pin)
              merged.push(cur)
            }
          }
          i++
        } else {
          merged.push(cur)
        }
      }
    }

    const anchors: Anchor[] = [...merged]
    const uf = createDisjointSet(anchors.length + 16)

    // Facing terminals on staggered rows can share a vertical bus inside the drawing.
    const fromLeft = Math.max(...anchors.filter(a => a.side > 0).map(a => a.x))
    const fromRight = Math.min(...anchors.filter(a => a.side < 0).map(a => a.x))
    const between = Math.round((fromLeft + fromRight) / 2)
    const innerBus = anchors.length >= 3 && anchors.every(a => a.side && !a.vertDir) &&
      new Set(anchors.map(a => a.row)).size === anchors.length &&
      Number.isFinite(between) && fromRight - fromLeft >= 28 &&
      rowPartsByRow.slice(Math.min(...anchors.map(a => a.row)), Math.max(...anchors.map(a => a.row)) + 1)
        .every(row => row.every(p => Math.abs(p.x - between) > 44)) &&
      anchors.every(a => rowPartsByRow[a.row].every(p =>
        p.x <= Math.min(a.x, between) || p.x >= Math.max(a.x, between)))
    const railSides = innerBus ? [0] : [-1, 1]
    for (const railSide of railSides) {
      const edgeIndicesByRow = new Map<number, number[]>()
      anchors.forEach((a, idx) => {
        const atEdge = railSide < 0 ? a.col === 0 : a.col === a.rowLen - 1
        if (innerBus || (atEdge && a.side === railSide)) {
          const list = edgeIndicesByRow.get(a.row) ?? []
          list.push(idx)
          edgeIndicesByRow.set(a.row, list)
        }
      })
      if (edgeIndicesByRow.size < 2) {
        continue
      }
      const railRowEntries = Array.from(edgeIndicesByRow.entries()).sort(([a], [b]) => a - b)
      const firstRow = railRowEntries[0][0], lastRow = railRowEntries[railRowEntries.length - 1][0]
      // An outside vertical part can continue straight into the rail above or below it.
      const continuations = rawAnchors.filter(a =>
        ((a.row === firstRow - 1 && a.vertDir === 1) || (a.row === lastRow + 1 && a.vertDir === -1)) &&
        a.col === (railSide < 0 ? 0 : a.rowLen - 1) &&
        rowPartsByRow.slice(firstRow, lastRow + 1).every(row => row.every(p => (a.x - p.x) * railSide >= 42)))
      const aligned = continuations.length > 0 && continuations.every(a => a.x === continuations[0].x)
      const railX = innerBus ? between : aligned ? continuations[0].x : railSide < 0 ? leftRailX : rightRailX
      const railPoints: { y: number; pin: string }[] = []
      let firstRailAnchorIdx: number | undefined
      for (const [r, indices] of railRowEntries) {
        const jPin = addJunction(railX, rowYs[r])
        if (!jPin) {
          continue
        }
        const railAnchor: Anchor = {
          pin: jPin,
          x: railX,
          y: rowYs[r],
          row: r,
          col: railSide < 0 ? -1 : anchors[indices[0]].rowLen,
          rowLen: anchors[indices[0]].rowLen,
          side: 0,
          vertDir: 0,
          isRail: true,
        }
        const railIdx = anchors.length
        anchors.push(railAnchor)
        if (firstRailAnchorIdx === undefined) {
          firstRailAnchorIdx = railIdx
        } else {
          uf.union(firstRailAnchorIdx, railIdx)
        }
        for (const origIdx of indices) {
          // The adjacent-row bus below connects each tap in order, including intermediate vertical legs.
          if (aligned && rawAnchors.some(a => a.vertDir !== 0 && a.row + a.vertDir === r)) {
            continue
          }
          connect(anchors[origIdx].pin, jPin)
          uf.union(origIdx, railIdx)
        }
        railPoints.push({ y: rowYs[r], pin: jPin })
      }
      for (let k = 1; k < railPoints.length; k++) {
        railSegments.push({ netIdx, x: railX, points: [railPoints[k - 1], railPoints[k]] })
      }
    }

    // Step B2: route vertical-part top/bottom pins onto clean horizontal buses on adjacent rows or shared rails.
    for (let r = 0; r < lines.length; r++) {
      for (const dir of [-1, 1] as const) {
        const vertIndices: number[] = []
        anchors.forEach((a, idx) => {
          if (a.row === r && a.vertDir === dir) {
            vertIndices.push(idx)
          }
        })
        if (!vertIndices.length) {
          continue
        }
        const adjRow = r + dir
        const hasAdj = adjRow >= 0 && adjRow < lines.length
        const adjHorizIndices: number[] = []
        if (hasAdj) {
          anchors.forEach((a, idx) => {
            if (a.row === adjRow && a.vertDir === 0) {
              adjHorizIndices.push(idx)
            }
          })
        }
        if (hasAdj && adjHorizIndices.length > 0) {
          const busY = rowYs[adjRow]
          const busPoints: { idx: number; pin: string; x: number }[] = adjHorizIndices.map((idx) => ({
            idx,
            pin: anchors[idx].pin,
            x: anchors[idx].x,
          }))
          const adjParts = rowPartsByRow[adjRow]
          for (const vIdx of vertIndices) {
            const v = anchors[vIdx]
            const existing = busPoints.find((pt) => Math.abs(pt.x - v.x) <= 2)
            if (existing) {
              connect(v.pin, existing.pin)
              uf.union(vIdx, existing.idx)
              continue
            }
            const clearOfParts = adjParts.every((p) => Math.abs(v.x - p.x) >= 42)
            const reachableHoriz = adjHorizIndices.some((hIdx) => {
              const hx = anchors[hIdx].x
              return adjParts.every((p) => !(p.x > Math.min(v.x, hx) + 2 && p.x < Math.max(v.x, hx) - 2))
            })
            if (!clearOfParts || hasJunctionAt(v.x, busY) || !reachableHoriz) {
              continue
            }
            const jPin = addJunction(v.x, busY)
            if (!jPin) {
              continue
            }
            const jIdx = anchors.length
            anchors.push({
              pin: jPin,
              x: v.x,
              y: busY,
              row: adjRow,
              col: v.col,
              rowLen: v.rowLen,
              side: 0,
              vertDir: 0,
            })
            railSegments.push({
              netIdx,
              x: v.x,
              points: [
                { y: v.y, pin: v.pin },
                { y: busY, pin: jPin },
              ].sort((p, q) => p.y - q.y),
            })
            uf.union(vIdx, jIdx)
            busPoints.push({ idx: jIdx, pin: jPin, x: v.x })
          }
          busPoints.sort((a, b) => a.x - b.x)
          for (let k = 1; k < busPoints.length; k++) {
            const leftPt = busPoints[k - 1]
            const rightPt = busPoints[k]
            if (uf.find(leftPt.idx) === uf.find(rightPt.idx)) {
              continue
            }
            const blocked = adjParts.some((p) => p.x > leftPt.x + 2 && p.x < rightPt.x - 2)
            if (!blocked) {
              connect(leftPt.pin, rightPt.pin)
              uf.union(leftPt.idx, rightPt.idx)
            }
          }
        } else if (vertIndices.length >= 2) {
          const busY = hasAdj ? rowYs[r] + dir * 58 : Math.max(24, rowYs[r] + dir * 66)
          const sortedVert = [...vertIndices].sort((ia, ib) => anchors[ia].x - anchors[ib].x)
          let prevJIdx: number | undefined
          let prevJPin: string | undefined
          let prevX: number | undefined
          for (const vIdx of sortedVert) {
            const v = anchors[vIdx]
            if (prevJIdx !== undefined && prevJPin !== undefined && prevX !== undefined && Math.abs(v.x - prevX) <= 2) {
              connect(v.pin, prevJPin)
              uf.union(vIdx, prevJIdx)
              continue
            }
            const jPin = addJunction(v.x, busY)
            if (!jPin) {
              continue
            }
            const jIdx = anchors.length
            anchors.push({
              pin: jPin,
              x: v.x,
              y: busY,
              row: r,
              col: v.col,
              rowLen: v.rowLen,
              side: 0,
              vertDir: dir,
              isBus: true,
            })
            railSegments.push({
              netIdx,
              x: v.x,
              points: [
                { y: v.y, pin: v.pin },
                { y: busY, pin: jPin },
              ].sort((p, q) => p.y - q.y),
            })
            uf.union(vIdx, jIdx)
            if (prevJIdx !== undefined && prevJPin !== undefined) {
              connect(prevJPin, jPin)
              uf.union(prevJIdx, jIdx)
            }
            prevJIdx = jIdx
            prevJPin = jPin
            prevX = v.x
          }
        }
      }
    }

    // Step C: collect same-row non-adjacent bridges between still-disconnected anchor components.
    const rowAnchorIndices = new Map<number, number[]>()
    anchors.forEach((a, idx) => {
      const list = rowAnchorIndices.get(a.row) ?? []
      list.push(idx)
      rowAnchorIndices.set(a.row, list)
    })
    for (const [r, indices] of rowAnchorIndices) {
      const repByComp = new Map<number, number>()
      const preferAnchor = (anchor: Anchor) => Boolean(anchor.isRail || anchor.isBus)
      for (const idx of indices) {
        const root = uf.find(idx)
        const prev = repByComp.get(root)
        if (prev === undefined || (preferAnchor(anchors[idx]) && !preferAnchor(anchors[prev]))) {
          repByComp.set(root, idx)
        }
      }
      const unique = Array.from(repByComp.values()).sort((ia, ib) => anchors[ia].x - anchors[ib].x)
      for (let k = 1; k < unique.length; k++) {
        const ia = unique[k - 1]
        const ib = unique[k]
        const a = anchors[ia]
        const b = anchors[ib]
        if (Math.abs(a.x - b.x) < 1) {
          connect(a.pin, b.pin)
          uf.union(ia, ib)
          continue
        }
        if (Boolean(a.isBus) !== Boolean(b.isBus)) {
          const bus = a.isBus ? a : b
          const other = a.isBus ? b : a
          if (!hasJunctionAt(other.x, bus.y)) {
            const jc = addJunction(other.x, bus.y)
            if (jc) {
              connect(other.pin, jc)
              connect(jc, bus.pin)
              uf.union(ia, ib)
              continue
            }
          }
        }
        const oneVertical = (a.vertDir !== 0) !== (b.vertDir !== 0)
        const rowParts = rowPartsByRow[r]
        const spanClear = rowParts.every(
          (p) => !(p.x > Math.min(a.x, b.x) + 2 && p.x < Math.max(a.x, b.x) - 2)
        )
        if (oneVertical && Math.abs(a.y - b.y) > 4 && spanClear) {
          const v = a.vertDir !== 0 ? a : b
          const h = a.vertDir !== 0 ? b : a
          const elbowY = v.y + v.vertDir * 22
          const matchingSeg = railSegments.find(
            (s) =>
              s.netIdx === netIdx &&
              s.x === v.x &&
              elbowY > s.points[0].y &&
              elbowY < s.points[s.points.length - 1].y
          )
          const ownerId = pinOwnerId(v.pin)
          const siblingBlocked = Object.entries(positions).some(
            ([pin, pos]) =>
              pinOwnerId(pin) === ownerId &&
              pin !== v.pin &&
              Math.abs(pos.y - v.y) <= 4 &&
              pos.x > Math.min(v.x, h.x) - 6 &&
              pos.x < Math.max(v.x, h.x) + 6
          )
          if (matchingSeg || siblingBlocked) {
            if (!hasJunctionAt(v.x, elbowY)) {
              const jTap = addJunction(v.x, elbowY)
              if (jTap) {
                if (matchingSeg) {
                  matchingSeg.points.push({ y: elbowY, pin: jTap })
                  matchingSeg.points.sort((p, q) => p.y - q.y)
                } else {
                  connect(v.pin, jTap)
                }
                connect(jTap, h.pin)
                uf.union(ia, ib)
                continue
              }
            }
          } else {
            connect(v.pin, h.pin)
            uf.union(ia, ib)
            continue
          }
        }
        uf.union(ia, ib)
        const dirHint = a.vertDir || b.vertDir
        const list = bridgesByRow.get(r) ?? []
        list.push({
          netIdx,
          row: r,
          a,
          b,
          minX: Math.min(a.x, b.x),
          maxX: Math.max(a.x, b.x),
          ...(dirHint ? { preferredSide: dirHint > 0 ? ('below' as const) : ('above' as const) } : {}),
        })
        bridgesByRow.set(r, list)
      }
    }

    netStates.push({ anchors, uf })
  }

  // Allocate non-overlapping above/below bypass corridors per row, deterministic across net ordering.
  const attachToEndpointOrRail = (netIdx: number, anchor: Anchor, cornerPin: string, cornerY: number) => {
    if (anchor.isRail) {
      const seg = railSegments.find(
        (s) =>
          s.netIdx === netIdx &&
          s.x === anchor.x &&
          cornerY > s.points[0].y &&
          cornerY < s.points[s.points.length - 1].y
      )
      if (seg) {
        seg.points.push({ y: cornerY, pin: cornerPin })
        seg.points.sort((p, q) => p.y - q.y)
        return
      }
    }
    connect(anchor.pin, cornerPin)
  }

  for (const hint of hints) {
    const candidates = [...bridgesByRow].flatMap(([r, tasks]) =>
      lines[r][0].row === hint.row ? tasks.filter(task => task.netIdx === hint.netIdx) : [])
    if (!candidates.length) {
      throw new Error(`第 ${hint.row} 行没有属于 ${hint.pin} 节点的跨线`)
    }
    if (candidates.length > 1) {
      throw new Error(`第 ${hint.row} 行的 ${hint.pin} 节点有多条跨线，请用 edits 指定拐角`)
    }
    if (candidates[0].side) {
      throw new Error(`第 ${hint.row} 行的 ${hint.pin} 节点重复指定跨线`)
    }
    candidates[0].side = hint.side
    candidates[0].heightRatio = hint.heightRatio
  }
  for (const [r, tasks] of Array.from(bridgesByRow.entries()).sort(([a], [b]) => a - b)) {
    tasks.sort((p, q) => Number(Boolean(q.side)) - Number(Boolean(p.side)) ||
      p.minX - q.minX || p.maxX - q.maxX || p.netIdx - q.netIdx)
    const occupied = new Map<string, { minX: number; maxX: number }[]>()
    const separateSides = twoPhotoRows && bridgesByRow.size === 1 && tasks.every(t => t.side) &&
      new Set(tasks.map(t => t.side)).size === tasks.length
    for (const task of tasks) {
      let placed = false
      for (let lane = 0; lane < 8 && !placed; lane++) {
        const sides: BridgeSide[] = task.side
          ? [task.side]
          : task.preferredSide === 'below'
            ? ['below', 'above']
            : ['above', 'below']
        for (const side of sides) {
          const key = `${side}:${lane}`
          const spans = occupied.get(key) ?? []
          if (spans.some((s) => task.minX <= s.maxX && s.minX <= task.maxX)) {
            continue
          }
          const minOffset = side === 'above' ? 54 : 62
          let offset = minOffset
          if (separateSides && task.heightRatio !== undefined) {
            const nextRowY = rowYs[side === 'above' ? r - 1 : r + 1]
            // Preserve enough clearance around the other row's components and captions.
            const limit = nextRowY === undefined ? Infinity : Math.abs(nextRowY - rowYs[r]) - 60
            offset = Math.max(minOffset, Math.min(limit, Math.round(loopWidth * task.heightRatio)))
          }
          const rawY = rowYs[r] + (side === 'above' ? -1 : 1) * (offset + lane * 24)
          const corridorY = Math.max(14, rawY)
          const jcA = addJunction(task.a.x, corridorY)
          const jcB = addJunction(task.b.x, corridorY)
          if (jcA && jcB) {
            attachToEndpointOrRail(task.netIdx, task.a, jcA, corridorY)
            attachToEndpointOrRail(task.netIdx, task.b, jcB, corridorY)
            connect(jcA, jcB)
          } else {
            if (task.side) {
              throw new Error('元件和接点已达上限，无法保留指定跨线')
            }
            connect(task.a.pin, task.b.pin)
          }
          spans.push({ minX: task.minX, maxX: task.maxX })
          occupied.set(key, spans)
          placed = true
          break
        }
      }
      if (!placed) {
        if (task.side) {
          throw new Error('指定方向的跨线通道已满，请用 edits 指定拐角')
        }
        connect(task.a.pin, task.b.pin)
      }
    }
  }

  // Emit outer vertical rail segments (including any split corridor junctions).
  for (const seg of railSegments) {
    for (let i = 1; i < seg.points.length; i++) {
      connect(seg.points[i - 1].pin, seg.points[i].pin)
    }
  }

  // Fallback Manhattan nearest-neighbor for any remaining cross-row connections within a net.
  for (const { anchors, uf } of netStates) {
    while (true) {
      let bestPair: [number, number, number] | undefined
      for (let i = 0; i < anchors.length; i++) {
        for (let j = i + 1; j < anchors.length; j++) {
          if (uf.find(i) === uf.find(j)) {
            continue
          }
          const dist = Math.abs(anchors[i].x - anchors[j].x) + Math.abs(anchors[i].y - anchors[j].y)
          if (!bestPair || dist < bestPair[2]) {
            bestPair = [i, j, dist]
          }
        }
      }
      if (!bestPair) {
        break
      }
      const [ia, ib] = bestPair
      connect(anchors[ia].pin, anchors[ib].pin)
      uf.union(ia, ib)
    }
  }

  return applyTestPointLabels({ ...applyEdits(graph, wiring), changes: undefined }, testPointHints, positions)
}

function applyTestPointLabels(builtGraph: CircuitGraph, testPointHints: TestPointHint[], positions: Record<string, PinInfo>) {
  if (testPointHints.length > 0) {
    const parts = builtGraph.parts.map((p) => ({ ...p }))
    let wires = [...builtGraph.wires]
    const usedIds = new Set(parts.map((p) => p.id))
    let ptSerial = 0
    const nextPointId = () => {
      let id: string
      do {
        id = 'Jpt' + ++ptSerial
      } while (usedIds.has(id))
      usedIds.add(id)
      return id
    }
    const resolvePinCoord = (pinId: string) => {
      const owner = parts.find((p) => p.id === pinOwnerId(pinId))
      if (!owner) {
        return { x: 0, y: 0 }
      }
      const idx = Math.max(0, terminals(owner).indexOf(pinId))
      const offset = portsFor(owner.kind, owner.rotation, owner.flipped)[idx] ?? { x: 0, y: 0 }
      return { x: owner.x + offset.x, y: owner.y + offset.y }
    }
    for (const { label, pin } of testPointHints) {
      const directWires = wires
        .map((w, idx) => ({ w, idx }))
        .filter(({ w }) => w[0] === pin || w[1] === pin)
      if (directWires.length === 0) {
        if (parts.length >= 80) {
          continue
        }
        const info = positions[pin]
        const dx = info?.side ? info.side * 34 : info?.vertDir ? 0 : 34
        const dy = info?.vertDir ? info.vertDir * 34 : 0
        const pos = resolvePinCoord(pin)
        const jId = nextPointId()
        parts.push({
          id: jId,
          kind: 'junction',
          name: '接线点',
          x: pos.x + dx,
          y: pos.y + dy,
          closed: true,
          nodeLabel: label,
        })
        wires.push([pin, jId + '.a'])
        continue
      }
      let taggedExisting = false
      for (const { w } of directWires) {
        const other = w[0] === pin ? w[1] : w[0]
        const jPart = parts.find((p) => p.kind === 'junction' && p.id + '.a' === other)
        if (jPart && !jPart.nodeLabel) {
          jPart.nodeLabel = label
          taggedExisting = true
          break
        }
      }
      if (taggedExisting || parts.length >= 80) {
        continue
      }
      const firstWire = directWires[0]
      const otherPin = firstWire.w[0] === pin ? firstWire.w[1] : firstWire.w[0]
      const p1 = resolvePinCoord(pin)
      const p2 = resolvePinCoord(otherPin)
      const jId = nextPointId()
      parts.push({
        id: jId,
        kind: 'junction',
        name: '接线点',
        x: Math.round((p1.x + p2.x) / 2),
        y: Math.round((p1.y + p2.y) / 2),
        closed: true,
        nodeLabel: label,
      })
      wires = [
        ...wires.slice(0, firstWire.idx),
        [pin, jId + '.a'],
        [jId + '.a', otherPin],
        ...wires.slice(firstWire.idx + 1),
      ]
    }
    builtGraph = { ...builtGraph, parts, wires }
  }
  return builtGraph
}
