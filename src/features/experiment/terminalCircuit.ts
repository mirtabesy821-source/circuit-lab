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

const roles: Partial<Record<Kind, Record<string, string>>> = {
  rheostat: { fixedA: 'a', fixedB: 'b', wiper: 'c' },
  changeover: { common: 'a', throwB: 'b', throwC: 'c' },
  transformer: { primary1: 'a', primary2: 'b', secondary1: 'c', secondary2: 'd' },
  relay: { coil1: 'a', coil2: 'b', common: 'c', contactD: 'd', contactE: 'e' },
}

export const terminalFields = {
  components: {
    type: 'array',
    description: '端子组接线模式的元件。有序按行自动排布，同一行按输入次序从左到右。',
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
        row: { type: 'integer', minimum: 0, maximum: 15, description: '可选教材行序，0 最上方' },
      },
    },
  },
  nets: {
    type: 'array',
    items: { type: 'array', minItems: 2, items: { type: 'string' } },
    description:
      '每组为直接由导线连接的接线柱。用 元件ID.a/b/c/d/e 或角色。变阻器 fixedA、fixedB、wiper（c、d 均接滑片）；双掷 common、throwB、throwC；变压器 primary1/2、secondary1/2；继电器 coil1/2、common、contactD/E。每个物理端子最多出现一次，悬空端省略。',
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

export function composeTerminals(raw: Record<string, unknown>, title: string): CircuitGraph {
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
  const rows = new Map<number, typeof raw.components>()
  for (const item of raw.components) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.kind !== 'string' ||
      !Object.hasOwn(partNames, item.kind)
    ) {
      throw new Error('端子模式含未知元件类型')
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
  const width = Math.max(460, Math.max(...lines.map((row) => row.length)) * 144 + 104)
  const edits: Edit[] = []
  lines.forEach((row, r) => {
    row.forEach((item, i) => {
      const x = width / 2 + (i - (row.length - 1) / 2) * 144
      edits.push({
        op: 'add',
        id: item.id,
        kind: item.kind,
        name: item.name,
        params: item.params,
        x,
        y: 84 + r * 116,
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
  const names = terminalNames(graph.parts)
  const positions = Object.fromEntries(
    graph.parts.flatMap((p) =>
      terminals(p).map((pin, i) => {
        const offset = portsFor(p.kind)[i]
        return [pin, { x: p.x + offset.x, y: p.y + offset.y, side: Math.sign(offset.x) }] as const
      })
    )
  )
  const used = new Set<string>()
  const wiring: Edit[] = []
  const partIds = new Set(graph.parts.map((p) => p.id))
  let serial = 0
  const connect = (from: string, to: string) => wiring.push({ op: 'connect', from, to })
  for (const group of raw.nets) {
    if (!Array.isArray(group) || group.length < 2 || group.length > 180) {
      throw new Error('每组 nets 需要 2–180 个端子')
    }
    const pins = group.map((value) => {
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
      for (const pin of pins.sort((a, b) => positions[a].y - positions[b].y)) {
        let id: string
        do {
          id = 'Jnet' + ++serial
        } while (partIds.has(id))
        partIds.add(id)
        const p = positions[pin]
        wiring.push({ op: 'add', kind: 'junction', id, x: p.x + side * 70, y: p.y })
        connect(pin, id + '.a')
        if (previous) {
          connect(previous, id + '.a')
        }
        previous = id + '.a'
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
  return raw.components.some((item) => item.row !== undefined)
    ? built
    : layoutTextbookCircuit(built)
}
