import {
  applianceNames,
  type ExperimentCommand,
  type MeterPosition,
  type SwitchPosition,
} from './contract.js'
import {
  circuitRows,
  partPosition,
  rowY,
  LEFT_RAIL,
  RIGHT_RAIL,
  type PartKind,
  type Point,
} from './board.js'
import type { Topology } from './circuits.js'
import {
  adjustmentFor,
  portsFor,
  RHEOSTAT_WIPER_Y,
  teachingNames,
  type TeachingKind,
} from './teachingParts.js'
import { sanitizePartParams, type PartParams } from './partParams.js'

export const partNames = {
  cell: '电池',
  ac: '交流电源',
  switch: '开关',
  lamp: '灯泡',
  junction: '接线点',
  ...applianceNames,
  ...teachingNames,
}
export type Kind = PartKind | 'junction' | TeachingKind
export type Piece = Point & {
  id: string
  kind: Kind
  name: string
  closed: boolean
  rotation?: 270
  flipped?: boolean
  bladeBelow?: boolean
  sourceSymbol?: 'plates' | 'dc'
  excludeBurnout?: boolean
  meterPolarity?: 'unmarked' | 'specified'
  setting?: number
  params?: PartParams
  auxiliary?: boolean
  nodeLabel?: string
}
export type Wire = [string, string]
export type InquiryStep = {
  question: string
  answer: string
  options?: string[]
  alternatives?: string[]
  retry: string
  hints: string[]
  clueIds?: string[]
  evidenceIds?: string[]
}
export type InquiryPrediction = {
  choice: string
  reason?: string
  submittedAt: number
  beforeLitLamps: string[]
  beforeClosed: Record<string, boolean>
  beforeWires?: string[]
}
export type InquiryPrompt = {
  question: string
  options: string[]
  targetAction?: string
  misconception?: string
  lockControls?: boolean
  prediction?: InquiryPrediction
  hintLevel?: number
  clueIds?: string[]
  blindTest?: boolean
  explained?: boolean
  explanationNote?: string
  steps?: InquiryStep[]
  answers?: string[]
  coachNote?: string
  thenPredict?: boolean
  checkedAfterPrediction?: boolean
}
export type RealLabSymptom =
  | 'all_off'
  | 'one_lit'
  | 'dim'
  | 'meter_reverse'
  | 'meter_zero'
  | 'check_only'
export type RealLabStage = 'verify' | 'simulate' | 'hardware_check' | 'remediate' | 'completed'
export type RealLabTwin = {
  photoFileId: string
  photoName: string
  symptom: RealLabSymptom
  symptomNote?: string
  recognizedSummary?: string
  uncertainNotes?: string[]
  stage: RealLabStage
  baseline?: { parts: Piece[]; wires: Wire[] }
  hardwareChecks?: string[]
  completedAt?: number
}
export type CircuitGraph = {
  title: string
  parts: Piece[]
  wires: Wire[]
  currentLabels?: Record<string, string>
  auxiliaryWires?: string[]
  checked: boolean
  changes?: { parts: string[]; wires: string[]; removedParts: string[]; removedWires: Wire[] }
  focus?: string
  explanation?: { fault: string; reason: string; correction: string }
  inquiry?: InquiryPrompt
  realLab?: RealLabTwin
}
export type Workspace = { graphs: CircuitGraph[]; active: number; version: number }
export const emptyGraph = (): CircuitGraph => ({
  title: '自由搭建',
  parts: [],
  wires: [],
  checked: false,
})
export const emptyWorkspace = (): Workspace => ({ active: 0, version: 0, graphs: [emptyGraph()] })
export const isSupply = (p: Piece) => p.kind === 'ac' || p.kind === 'cell'
export const terminals = (p: Piece) => portsFor(p.kind).map((_, i) => p.id + '.' + 'abcde'[i])
export const pairKey = (a: string, b: string) => [a, b].sort().join('|')
export function isAuxiliaryWire(
  wire: Wire,
  parts: readonly Piece[],
  auxiliaryWires?: readonly string[]
): boolean {
  if (auxiliaryWires?.includes(pairKey(wire[0], wire[1]))) {
    return true
  }
  const auxIds = new Set(parts.filter((p) => p.auxiliary).map((p) => p.id))
  return auxIds.has(wire[0].split('.')[0]) || auxIds.has(wire[1].split('.')[0])
}
export function labelsOnWires(labels: CircuitGraph['currentLabels'], wires: Wire[]) {
  if (!labels) {
    return undefined
  }
  const connected = new Set(wires.map(([a, b]) => pairKey(a, b)))
  return Object.fromEntries(Object.entries(labels).filter(([wire]) => connected.has(wire)))
}
export function newPiece(kind: Kind, id: string, position: Point): Piece {
  return { id, kind, ...position, name: partNames[kind], closed: kind !== 'switch' }
}
const partIdPrefixes: Partial<Record<Kind, string>> = {
  cell: 'E',
  ac: 'E',
  switch: 'S',
  lamp: 'L',
  junction: 'J',
  resistor: 'R',
  resistanceBox: 'Rx',
  buzzer: 'BZ',
  rheostat: 'Rp',
  ammeter: 'A',
  voltmeter: 'V',
  capacitor: 'C',
  inductor: 'L',
  transformer: 'T',
  motor: 'M',
  galvanometer: 'G',
  thermistor: 'Rt',
  photoresistor: 'Rl',
  fuse: 'F',
  relay: 'K',
  changeover: 'S',
}
export function nextId(parts: Piece[], kind: Kind) {
  const prefix = partIdPrefixes[kind] ?? 'D'
  let i = 1
  while (parts.some((p) => p.id === prefix + i)) {
    i++
  }
  return prefix + i
}

/** Keep original drawing symbols and net IDs intact when assigning display labels to generic model IDs. */
export function partDisplayAliases(parts: Piece[]): Map<string, string> {
  const used = new Set(parts.map(p => p.id))
  const aliases = new Map<string, string>()
  const conflicts: { id: string; prefix: string }[] = []
  const candidates = parts.filter(p => p.kind !== 'junction' && p.id.startsWith(p.kind))
  candidates.sort((a, b) => a.id.localeCompare(b.id))
  for (const { id, kind } of candidates) {
    const suffix = id.slice(kind.length)
    const prefix = partIdPrefixes[kind]
    if (!prefix || !/^[1-9]\d*$/.test(suffix)) {
      continue
    }
    const symbol = prefix + suffix
    if (used.has(symbol)) {
      conflicts.push({ id, prefix })
    } else {
      aliases.set(id, symbol)
      used.add(symbol)
    }
  }
  // Reserve every available original number before numbering parts with a conflicting symbol.
  for (const { id, prefix } of conflicts) {
    let i = 1
    while (used.has(prefix + i)) {
      i++
    }
    aliases.set(id, prefix + i)
    used.add(prefix + i)
  }
  return aliases
}
export function partInsets(kind: Kind, rotation?: 270) {
  if (kind === 'junction') {
    return { left: 5, right: 22, top: 20, bottom: 5 }
  }
  return {
    left: rotation ? 28 : 42,
    right: 42,
    top:
      kind === 'rheostat' || rotation ? 60 : kind === 'voltmeter' ? 48 : kind === 'lamp' ? 35 : 30,
    bottom: rotation ? 44 : 46,
  }
}
export function editablePosition(
  { x, y }: Point,
  kind: Kind,
  rotation?: 270,
  width?: number,
  height = 8192
): Point {
  // A junction placed on an existing wire can lie inside the drag handle's screen margins.
  const margin = kind === 'junction' && width === undefined
    ? { left: 0, right: 0, top: 0, bottom: 0 } : partInsets(kind, rotation)
  return {
    x: Math.max(margin.left, Math.min(Math.floor((width ?? 8192) - margin.right), Math.round(x))),
    y: Math.max(margin.top, Math.min(Math.floor(height - margin.bottom), Math.round(y))),
  }
}
export function editGraph(workspace: Workspace, index: number, graph: CircuitGraph): Workspace {
  return {
    active: index,
    version: workspace.version + 1,
    graphs: workspace.graphs.map((g, i) => (i === index ? graph : g)),
  }
}

export function moveWiredPart(parts: Piece[], wires: Wire[], moved: Piece): Piece[] {
  const changes = new Map([[moved.id, moved]])
  if (moved.kind !== 'junction') {
    const pins: Record<string, Point & { part: Piece; neighbors: string[] }> = Object.create(null)
    for (const part of parts) {
      const ports = portsFor(part.kind, part.rotation, part.flipped)
      terminals(part).forEach((pin, i) => {
        pins[pin] = { part, x: part.x + ports[i].x, y: part.y + ports[i].y, neighbors: [] }
      })
    }
    for (const [a, b] of wires) {
      pins[a].neighbors.push(b)
      pins[b].neighbors.push(a)
    }
    const ports = portsFor(moved.kind, moved.rotation, moved.flipped)
    terminals(moved).forEach((pin, i) => {
      const before = pins[pin]
      for (const adjacent of before.neighbors) {
        const { part: corner, neighbors: links } = pins[adjacent]
        if (corner.kind !== 'junction' || links.length !== 2) {
          continue
        }
        // A degree-two elbow can slide along the other leg. Branch taps stay anchored.
        const far = pins[links[0] === pin ? links[1] : links[0]]
        for (const axis of ['x', 'y'] as const) {
          const rail = axis === 'x' ? 'y' : 'x'
          if (corner[rail] !== far[rail] || before[rail] === corner[rail]) {
            continue
          }
          // Keep a selectable stub when the moving row/column meets its neighboring tap.
          const gap = corner[axis] - far[axis]
          const compressed = Math.abs(gap) === 10 && Math.abs(before[axis] - far[axis]) < 10
          if (before[axis] !== corner[axis] && !compressed) {
            continue
          }
          const target = moved[axis] + ports[i][axis]
          const next = Math.abs(target - far[axis]) >= 10
            ? target : far[axis] + 10 * (Math.sign(gap) || 1)
          changes.set(corner.id, { ...corner, [axis]: next })
        }
      }
    })
  }
  return parts.map((p) => changes.get(p.id) ?? p)
}
export type Edit =
  | {
      op: 'add'
      kind: Kind
      id: string
      x: number
      y: number
      rotation?: 270
      flipped?: boolean
      name?: string
      params?: Partial<PartParams>
    }
  | { op: 'remove'; id: string }
  | { op: 'connect' | 'disconnect'; from: string; to: string }
  | { op: 'move'; id: string; x: number; y: number; rotation?: 270 | null; flipped?: boolean }
  | { op: 'set'; id: string; closed: boolean }
  | { op: 'adjust'; id: string; value: number }
  | { op: 'configure'; id: string; params?: Partial<PartParams> | null; name?: string }

type WireHit = { point: Point; direction: Point }

function inlinePosition(parts: Piece[], part: Piece, center: Point, verticalWire: boolean): Point {
  const origin = editablePosition(center, part.kind, part.rotation)
  if (part.kind === 'junction') {
    return origin
  }
  const along = verticalWire ? 'y' : 'x', across = verticalWire ? 'x' : 'y'
  function footprint(p: Piece, axis: 'x' | 'y') {
    const ports = portsFor(p.kind, p.rotation, p.flipped).map(port => port[axis])
    const body = p.kind === 'junction' ? 3 : 34
    const caption = p.kind !== 'junction' && !p.rotation && axis === 'y' ? partInsets(p.kind).bottom : 0
    return { min: Math.min(-body, ...ports), max: Math.max(body, caption, ...ports) }
  }
  const span = footprint(part, along), depth = footprint(part, across)
  const blocked: { min: number; max: number }[] = []
  for (const other of parts) {
    if (other.id === part.id) {
      continue
    }
    const edge = footprint(other, along)
    if (origin[along] + span.max < other[along] + edge.min - 4 ||
        origin[along] + span.min > other[along] + edge.max + 4) {
      continue
    }
    const side = footprint(other, across)
    blocked.push({
      min: other[across] + side.min - depth.max - 8,
      max: other[across] + side.max - depth.min + 8,
    })
  }
  // On short wires, take the closest free position perpendicular to the original run.
  const candidates = [origin[across], ...blocked.flatMap(({ min, max }) => [min, max])]
  candidates.sort((a, b) => Math.abs(a - origin[across]) - Math.abs(b - origin[across]))
  for (const value of candidates) {
    const at = editablePosition({ ...origin, [across]: value }, part.kind, part.rotation)
    if (blocked.every(({ min, max }) => at[across] <= min || at[across] >= max)) {
      return at
    }
  }
  throw new Error('导线两侧没有放置元件的空间')
}

function inlinePlacement(parts: Piece[], part: Piece, { point, direction }: WireHit) {
  const pins = terminals(part)
  // Use a fixed end and the wiper, the selected throw, or the primary/coil pair.
  const last = part.kind === 'rheostat' ? 3 : part.kind === 'changeover' && !part.closed ? 2
    : Math.min(1, pins.length - 1)
  const offsets = portsFor(part.kind)
  const vertical = Math.abs(offsets[last].y - offsets[0].y) > Math.abs(offsets[last].x - offsets[0].x)
  const verticalWire = Math.abs(direction.y) > Math.abs(direction.x)
  const rotation = pins.length === 1 ? part.rotation : vertical === verticalWire ? undefined : 270
  const ports = portsFor(part.kind, rotation, part.flipped)
  const a = ports[0], b = ports[last]
  const forward = (b.x - a.x) * direction.x + (b.y - a.y) * direction.y >= 0
  const center = { x: point.x - (a.x + b.x) / 2, y: point.y - (a.y + b.y) / 2 }
  const position = inlinePosition(parts, { ...part, rotation }, center, verticalWire)
  const edit: Edit = { op: 'move', id: part.id, rotation: rotation ?? null, ...position }
  return { edit, entry: pins[forward ? 0 : last], exit: pins[forward ? last : 0] }
}

export function insertOnWire(graph: CircuitGraph, [from, to]: Wire, hit: WireHit, partId?: string) {
  let placement: { edit: Edit; entry: string; exit: string }
  if (partId === undefined) {
    const id = nextId(graph.parts, 'junction')
    placement = { edit: { op: 'add', kind: 'junction', id, ...hit.point }, entry: id + '.a', exit: id + '.a' }
  } else {
    const part = graph.parts.find(p => p.id === partId)
    if (!part) {
      throw new Error('找不到元件 ' + partId)
    }
    const pins = terminals(part)
    if (graph.wires.some(([a, b]) => pins.includes(a) || pins.includes(b))) {
      throw new Error('已接线的元件不能自动插入导线')
    }
    placement = inlinePlacement(graph.parts, part, hit)
  }
  const { edit, entry, exit } = placement
  const next = applyEdits(graph, [
    edit,
    { op: 'disconnect', from, to },
    { op: 'connect', from, to: entry },
    { op: 'connect', from: exit, to },
  ])
  const label = graph.currentLabels?.[pairKey(from, to)]
  if (label) {
    next.currentLabels = { ...next.currentLabels, [pairKey(from, entry)]: label }
  }
  return next
}

export function markChanges(before: CircuitGraph, after: CircuitGraph): CircuitGraph {
  if (!before.parts.length) {
    return after
  }
  const oldParts = new Map(before.parts.map((p) => [p.id, p]))
  const currentIds = new Set(after.parts.map((p) => p.id))
  const wireKeys = (graph: CircuitGraph) => new Set(graph.wires.map(([a, b]) => pairKey(a, b)))
  const oldWires = wireKeys(before),
    newWires = wireKeys(after)
  const parts = after.parts
    .filter((p) => {
      const old = oldParts.get(p.id)
      return (
        !old ||
        old.kind !== p.kind ||
        old.name !== p.name ||
        old.closed !== p.closed ||
        old.setting !== p.setting ||
        JSON.stringify(old.params ?? null) !== JSON.stringify(p.params ?? null) ||
        old.x !== p.x ||
        old.y !== p.y ||
        old.rotation !== p.rotation ||
        Boolean(old.flipped) !== Boolean(p.flipped)
      )
    })
    .map((p) => p.id)
  const wires = [...newWires].filter((key) => !oldWires.has(key))
  const removedParts = before.parts
    .filter((p) => !currentIds.has(p.id) && p.kind !== 'junction')
    .map((p) => p.id)
  const removedWires = before.wires.filter(([a, b]) => !newWires.has(pairKey(a, b)))
  const changed = parts.length || wires.length || removedParts.length || removedWires.length
  return { ...after, changes: changed ? { parts, wires, removedParts, removedWires } : undefined }
}

export function applyEdits(original: CircuitGraph, edits: Edit[], { pruneDangling = false } = {}): CircuitGraph {
  let { parts, wires, checked } = original
  const hasRemoval = edits.some((e) => e.op === 'disconnect' || e.op === 'remove')
  const addedJunctions = new Set(
    edits
      .filter((e): e is Extract<Edit, { op: 'add' }> => e.op === 'add' && e.kind === 'junction')
      .map((e) => e.id)
  )
  for (const edit of edits) {
    switch (edit.op) {
      case 'add': {
        if (
          !Object.hasOwn(partNames, edit.kind) ||
          typeof edit.id !== 'string' ||
          !/^[A-Za-z][\w-]{0,35}$/.test(edit.id) ||
          parts.some((p) => p.id === edit.id) ||
          parts.length >= 80
        ) {
          throw new Error('元件编号重复、无效或元件已满')
        }
        if (!Number.isFinite(edit.x) || !Number.isFinite(edit.y)) {
          throw new Error('元件位置无效')
        }
        if (edit.rotation !== undefined && (edit.rotation !== 270 || edit.kind === 'junction')) {
          throw new Error('元件旋转角度无效')
        }
        if (edit.flipped !== undefined && typeof edit.flipped !== 'boolean') {
          throw new Error('元件翻转标记无效')
        }
        const customName =
          edit.name === undefined ? undefined : typeof edit.name === 'string' ? edit.name.trim() : ''
        if (edit.name !== undefined && (!customName || customName.length > 24)) {
          throw new Error('元件名称必须为 1 至 24 个字符')
        }
        const sanitizedParams = sanitizePartParams(edit.kind, edit.params)
        parts = [
          ...parts,
          {
            ...newPiece(edit.kind, edit.id, editablePosition(edit, edit.kind, edit.rotation)),
            ...(customName ? { name: customName } : {}),
            ...(edit.rotation ? { rotation: 270 as const } : {}),
            ...(edit.flipped ? { flipped: true } : {}),
            ...(sanitizedParams ? { params: sanitizedParams } : {}),
          },
        ]
        break
      }
      case 'connect':
      case 'disconnect': {
        const pins = new Set(parts.flatMap(terminals))
        if (!pins.has(edit.from) || !pins.has(edit.to) || edit.from === edit.to) {
          throw new Error('请选择两个不同的有效接线端')
        }
        const key = pairKey(edit.from, edit.to)
        const exists = wires.some(([a, b]) => pairKey(a, b) === key)
        if (edit.op === 'connect') {
          if (exists) {
            throw new Error('这两个端子已有导线')
          }
          if (wires.length >= 180) {
            throw new Error('导线数量已达上限')
          }
          wires = [...wires, [edit.from, edit.to]]
        } else {
          if (!exists) {
            throw new Error('找不到要移除的导线')
          }
          wires = wires.filter(([a, b]) => pairKey(a, b) !== key)
        }
        break
      }
      case 'move':
      case 'remove':
      case 'adjust':
      case 'configure':
      case 'set': {
        const part = parts.find((p) => p.id === edit.id)
        if (!part) {
          throw new Error('找不到元件 ' + edit.id)
        }
        if (edit.op === 'remove') {
          const pins = terminals(part)
          parts = parts.filter((p) => p !== part)
          wires = wires.filter(([a, b]) => !pins.includes(a) && !pins.includes(b))
        } else if (edit.op === 'move') {
          if (!Number.isFinite(edit.x) || !Number.isFinite(edit.y)) {
            throw new Error('元件位置无效')
          }
          if (
            edit.rotation !== undefined &&
            edit.rotation !== null &&
            (edit.rotation !== 270 || part.kind === 'junction')
          ) {
            throw new Error('元件旋转角度无效')
          }
          if (edit.flipped !== undefined && typeof edit.flipped !== 'boolean') {
            throw new Error('元件翻转标记无效')
          }
          const nextRotation = edit.rotation === null ? undefined : (edit.rotation ?? part.rotation)
          const nextFlipped =
            edit.flipped === undefined ? part.flipped : edit.flipped || undefined
          parts = moveWiredPart(parts, wires, {
            ...part, ...editablePosition(edit, part.kind, nextRotation),
            rotation: nextRotation, flipped: nextFlipped,
          })
        } else if (edit.op === 'adjust') {
          const control = adjustmentFor(part.kind)
          if (
            !control ||
            !Number.isInteger(edit.value) ||
            edit.value < 0 ||
            edit.value > control.max
          ) {
            throw new Error('元件调节值超出范围')
          }
          parts = parts.map((p) => (p === part ? { ...p, setting: edit.value } : p))
        } else if (edit.op === 'configure') {
          let nextName = part.name
          if (edit.name !== undefined) {
            if (typeof edit.name !== 'string' || !edit.name.trim() || edit.name.trim().length > 24) {
              throw new Error('元件名称必须为 1 至 24 个字符')
            }
            nextName = edit.name.trim()
          }
          if (part.kind === 'junction' && edit.params !== undefined && edit.params !== null) {
            throw new Error('接线点不支持参数设置')
          }
          const nextParams =
            edit.params === null
              ? undefined
              : edit.params === undefined
                ? part.params
                : sanitizePartParams(part.kind, edit.params, part.params)
          parts = parts.map((p) => {
            if (p !== part) {
              return p
            }
            const next: Piece = { ...p, name: nextName }
            if (nextParams) {
              next.params = nextParams
            } else {
              delete next.params
            }
            return next
          })
        } else {
          if (
            !['switch', 'lamp', 'changeover', 'fuse'].includes(part.kind) ||
            typeof edit.closed !== 'boolean'
          ) {
            throw new Error('该元件不能执行这项通断操作')
          }
          parts = parts.map((p) => (p === part ? { ...p, closed: edit.closed } : p))
          checked ||= (part.kind === 'switch' && edit.closed) || part.kind === 'changeover'
        }
        break
      }
      default:
        throw new Error('无法识别的画布操作')
    }
  }
  if (hasRemoval) {
    const remaining = new Set(wires.map(([a, b]) => pairKey(a, b)))
    const affected = original.wires.filter(([a, b]) => !remaining.has(pairKey(a, b))).flat()
    const junctions = new Map(parts.filter(p => p.kind === 'junction' && !addedJunctions.has(p.id))
      .map(p => [p.id + '.a', p]))
    const removed = new Set<Piece>()
    for (const pin of affected) {
      const junction = junctions.get(pin)
      if (!junction || removed.has(junction)) {
        continue
      }
      const incident = wires.filter(w => w.includes(pin))
      if (incident.length > (pruneDangling ? 1 : 0)) {
        continue
      }
      removed.add(junction)
      if (incident.length) {
        const [a, b] = incident[0]
        affected.push(a === pin ? b : a)
        wires = wires.filter(w => w !== incident[0])
      }
    }
    parts = parts.filter(p => !removed.has(p))
  }
  const onlyMoved = edits.every((e) => e.op === 'move')
  const guide = original.inquiry
  const verifyingPrediction = guide?.thenPredict && guide.answers?.length === guide.steps?.length &&
    edits.every(e => e.op === 'set')
  return markChanges(original, {
    ...original,
    parts,
    wires,
    ...(original.currentLabels && wires !== original.wires
      ? { currentLabels: labelsOnWires(original.currentLabels, wires) }
      : {}),
    checked,
    ...(onlyMoved ? {} : { focus: undefined, explanation: undefined }),
    ...(guide?.steps && !onlyMoved && !verifyingPrediction ? { inquiry: undefined } : {}),
  })
}

function fromTemplate(
  command: ExperimentCommand,
  topology: Topology,
  switches: SwitchPosition
): CircuitGraph {
  const household = command.action === 'open_appliance_circuit'
  const loads = household
    ? command.appliances.map((kind) => ({ kind, name: applianceNames[kind] }))
    : [1, 2].map((i) => ({ kind: 'lamp' as const, name: '灯泡 L' + i }))
  const graph = emptyGraph()
  graph.title = household
    ? loads.length > 1
      ? '家庭用电 · 并联'
      : '家庭用电'
    : topology === 'series'
      ? '两盏灯串联'
      : '两盏灯并联'
  const rows = circuitRows(loads, topology, household, switches)
  rows.forEach((row, r) => {
    const left = 'Jleft' + r,
      right = 'Jright' + r
    for (const [id, x] of [
      [left, LEFT_RAIL],
      [right, RIGHT_RAIL],
    ] as const) {
      graph.parts.push(newPiece('junction', id, { x, y: rowY(r) }))
    }
    if (r > 0) {
      graph.wires.push(
        ['Jleft' + (r - 1) + '.a', left + '.a'],
        ['Jright' + (r - 1) + '.a', right + '.a']
      )
    }
    let previous = left + '.a'
    row.forEach((part, i) => {
      const id = part.kind === 'lamp' ? 'L' + (part.index + 1) : part.id
      graph.parts.push({
        ...newPiece(part.kind, id, partPosition(r, i, row.length)),
        name: part.name,
        closed: part.kind !== 'switch' || (household && part.index >= 0),
      })
      graph.wires.push([previous, id + '.a'])
      previous = id + '.b'
    })
    graph.wires.push([previous, right + '.a'])
  })
  return graph
}

function resistanceMeasurement(internal: boolean): CircuitGraph {
  const left = internal ? 92 : 58
  const voltageLeft = internal ? 45 : left
  const resistorX = internal ? 166 : 142
  const resistorY = 152
  const upperY = resistorY + RHEOSTAT_WIPER_Y
  const branchRight = internal ? 236 : 226
  const voltageLead: Wire[] = internal
    ? [
        ['JvoltL.a', 'JvoltReturn.a'],
        ['JvoltReturn.a', 'J3.a'],
      ]
    : [['JvoltL.a', 'J1.a']]
  return {
    title: '伏安法测电阻 · 电流表' + (internal ? '内接' : '外接'),
    checked: false,
    parts: [
      newPiece('voltmeter', 'V', { x: resistorX, y: upperY }),
      { ...newPiece('resistor', 'R', { x: resistorX, y: resistorY }), name: '待测电阻' },
      newPiece('rheostat', 'Rp', { x: 306, y: resistorY }),
      { ...newPiece('ammeter', 'A', { x: left, y: 246 }), rotation: 270 },
      newPiece('cell', 'E', { x: 166, y: 336 }),
      newPiece('switch', 'S', { x: 295, y: 336 }),
      newPiece('junction', 'J1', { x: left, y: resistorY }),
      newPiece('junction', 'J2', { x: branchRight, y: resistorY }),
      newPiece('junction', 'J3', { x: left, y: 336 }),
      newPiece('junction', 'JvoltL', { x: voltageLeft, y: upperY }),
      newPiece('junction', 'JvoltR', { x: branchRight, y: upperY }),
      newPiece('junction', 'JupperR', { x: 405, y: upperY }),
      newPiece('junction', 'JlowerR', { x: 405, y: 336 }),
      ...(internal ? [newPiece('junction', 'JvoltReturn', { x: voltageLeft, y: 336 })] : []),
    ],
    wires: [
      ['E.a', 'J3.a'],
      ['J3.a', 'A.a'],
      ['A.b', 'J1.a'],
      ['J1.a', 'R.a'],
      ['R.b', 'J2.a'],
      ['J2.a', 'Rp.a'],
      ['Rp.d', 'JupperR.a'],
      ['JupperR.a', 'JlowerR.a'],
      ['JlowerR.a', 'S.b'],
      ['S.a', 'E.b'],
      ['V.a', 'JvoltL.a'],
      ...voltageLead,
      ['V.b', 'JvoltR.a'],
      ['JvoltR.a', 'J2.a'],
    ],
  }
}

function parallelCurrentMeasurement(position: MeterPosition): CircuitGraph {
  const location = { branch1: 'L1 支路', branch2: 'L2 支路', main: '干路' }[position]
  const graph = emptyGraph()
  graph.title = '并联电路电流 · 测' + location
  const leftRail = position === 'main' ? 46 : LEFT_RAIL
  const lowerBranchY = 179
  const supplyY = lowerBranchY + (position === 'main' ? 146 : 104)
  const rows = [
    [newPiece('lamp', 'L1', { x: 142, y: 75 })],
    [newPiece('lamp', 'L2', { x: 142, y: lowerBranchY })],
    [newPiece('switch', 'S', { x: 142, y: supplyY }), newPiece('cell', 'E', { x: 304, y: supplyY })],
  ]
  if (position !== 'main') {
    const branch = rows[position === 'branch1' ? 0 : 1]
    branch.push(newPiece('ammeter', 'A', { x: 304, y: branch[0].y }))
  }
  rows.forEach((row, i) => {
    const left = 'Jleft' + i
    const right = 'Jright' + i
    const y = row[0].y
    graph.parts.push(
      newPiece('junction', left, { x: leftRail, y }),
      ...row,
      newPiece('junction', right, { x: RIGHT_RAIL, y })
    )
    let previous = left + '.a'
    for (const p of row) {
      graph.wires.push([previous, p.id + '.a'])
      previous = p.id + '.b'
    }
    graph.wires.push([previous, right + '.a'])
    if (i > 0) {
      graph.wires.push(['Jright' + (i - 1) + '.a', right + '.a'])
      if (i === 2 && position === 'main') {
        // Current goes up the left rail. The positive terminal of a 270° meter is at the bottom.
        const meter = newPiece('ammeter', 'A', { x: leftRail, y: (lowerBranchY + supplyY) / 2 })
        graph.parts.push({ ...meter, rotation: 270 })
        graph.wires.push([left + '.a', 'A.a'], ['A.b', 'Jleft1.a'])
      } else {
        graph.wires.push(['Jleft' + (i - 1) + '.a', left + '.a'])
      }
    }
  })
  graph.currentLabels = {
    [pairKey('L1.b', position === 'branch1' ? 'A.a' : 'Jright0.a')]: 'I₁',
    [pairKey('L2.b', position === 'branch2' ? 'A.a' : 'Jright1.a')]: 'I₂',
    [pairKey('Jright1.a', 'Jright2.a')]: 'I',
  }
  return graph
}

export function templateWorkspace(command: ExperimentCommand): Workspace {
  if (command.action === 'open_experiment' && command.circuit === 'parallel_current_measurement') {
    return { active: 0, version: 0, graphs: [parallelCurrentMeasurement(command.meterPosition)] }
  }
  if (command.action === 'open_experiment' && command.circuit === 'voltmeter_ammeter_resistance') {
    return {
      active: 0,
      version: 0,
      graphs: [resistanceMeasurement(command.connection === 'internal')],
    }
  }
  if (command.action === 'open_appliance_circuit') {
    return {
      active: 0,
      version: 0,
      graphs: [fromTemplate(command, 'parallel', 'main_and_branches')],
    }
  }
  const circuits = command.action === 'compare_experiments' ? command.circuits : [command.circuit]
  return {
    active: 0,
    version: 0,
    graphs: circuits.map((c) =>
      fromTemplate(
        command,
        c === 'two_lamps_series' ? 'series' : 'parallel',
        command.switchPosition
      )
    ),
  }
}
