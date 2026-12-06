import type { ClientToolDefinition } from '../../services/api/types.js'
import { isAuxiliaryWire, terminals, type CircuitGraph, type Piece } from './editorGraph.js'
import { inspectCircuit, wireNodeGroups } from './inspectCircuit.js'
import { resolvedParams } from './partParams.js'
import { terminalFields } from './terminalCircuit.js'
import { portsFor } from './teachingParts.js'
import type { PhotoDrawingCheck } from './checkPrintedWiring.js'
import type { PhotoRegion, printedParallelMeter } from './printedParallelMeter.js'
import type { PrintedLayout } from './printedLayout.js'
import { placePrintedParts } from './paperPlacement.js'
import type { PrintedCell } from './printedCells.js'
import type { OpenBlade } from './printedSwitches.js'
import type { PrintedFixed, PrintedRheostat } from './printedRheostats.js'

const componentFields = terminalFields.components.items.properties
const visibleKinds = componentFields.kind.enum.filter(kind => kind !== 'junction')
const aSides = ['left', 'right', 'top', 'bottom'] as const
const polarityMeters = new Set(['ammeter', 'voltmeter', 'galvanometer'])
type ASide = typeof aSides[number]

const readSource: ClientToolDefinition = {
  name: 'read_uploaded_circuits',
  description:
    '若学生指定了题号（如“12题”“第2题”），只抄该题对应的原图，忽略页内其他题目；未指定时再看整页。一次抄完目标题目的元件、物理接线、跨线与测试点（a/b/c等）。单幅图立即绘制；无电源的局部电路按原图现有元件如实抄录，勿编造电源。图形选项逐幅登记并保留错接；仪表读数图和文字选项不单列。',
  input_schema: {
    type: 'object',
    required: ['choice', 'diagrams'],
    properties: {
      choice: { type: 'boolean', description: '题目要求从多个电路图选项中判对错时填 true。' },
      diagrams: {
        type: 'array',
        minItems: 1,
        maxItems: 6,
        items: {
          type: 'object',
          required: ['label', 'rows', 'nets', 'openSwitches', 'bridges'],
          properties: {
            label: { type: 'string', description: '原题图号，如 A、乙。没有图号时按顺序命名。' },
            referenceReadings: {
              type: 'array',
              description: '逐个记录题设明确给出的表读数（V 或 A）或同类表的读数比。每组开关操作均填写当时全部闭合的 closedSwitches；原图状态可省略该字段。示数增加/减少时换算为该状态的新读数。未知但可解的阻值、电压从各状态求出。忽略选项假设；没有填 []。',
              items: { type: 'object', required: ['meter'], properties: {
                meter: { type: 'string' }, value: { type: 'number' }, relativeTo: { type: 'string' }, factor: { type: 'number' },
                closedSwitches: { type: 'array', items: { type: 'string' } },
              } },
            },
            resistanceRatios: {
              type: 'array', description: '逐项登记 R(part) = factor × R(base)。电源 ID 表示内阻 r，滑动变阻器 ID 表示整条电阻丝的最大阻值，灯泡、表头和定值电阻 ID 表示其阻值。仅给比例时选择满足比例的正值演示。未给出关系填 []，不要采纳选项假设。',
              items: { type: 'object', required: ['part', 'base', 'factor'], properties: {
                part: { type: 'string' }, base: { type: 'string' }, factor: { type: 'number' },
              } },
            },
            region: {
              type: 'array', minItems: 4, maxItems: 4, items: { type: 'number', minimum: 0, maximum: 1000 },
              description: '相对于整张原照以 0–1000 填 [左,上,右,下]，框入本图的完整导线、元件和最外侧接点。平台据此量取元件间距；同页多题分别取所问题图的范围。',
            },
            rows: {
              type: 'array',
              description: '从上到下逐行抄元件，每行从左到右；导线接点不列为元件。若含竖放电源/支路或上下行元件数不等，请填 col（0 起递增）保持各行列位对齐。',
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['id', 'kind'],
                  properties: {
                    id: componentFields.id,
                    kind: { type: 'string', enum: visibleKinds },
                    sourceSymbol: { type: 'string', enum: ['plates', 'dc'], description: '仅用于 cell。按原图符号填写，长短极板为 plates，圆圈内正负号为 dc。原图电源标注如 E,r 抄入 name。' },
                    excludeBurnout: { type: 'boolean', description: '仅用于灯泡。题干明确说该灯不会烧坏或忽略烧毁时填 true，否则填 false。保留真实电阻与额定电压。' },
                    boxCaption: { type: 'string', description: '仅在图形无调节箭头、题干却点名该元件为电阻箱时，抄出指明该元件的短句。' },
                    aSide: { type: 'string', enum: [...aSides], description: '物理 a 端在纸面的方位。电池必填长线正极所在侧，普通开关必填刀片固定支点所在侧，竖放元件均应标注 top 或 bottom。' },
                    meterPolarity: { type: 'string', enum: ['unmarked', 'specified'], description: '电流表、电压表仅印圆圈字母且题意无指定极性时填 unmarked。印有符号、接线柱标记或题面明确提到反接时填 specified。' },
                    col: componentFields.col,
                    name: componentFields.name,
                    leads: {
                      type: 'object', required: ['fixedA', 'fixedB', 'wiper'],
                      properties: { fixedA: { type: 'string' }, fixedB: { type: 'string' }, wiper: { type: 'string' }, secondWiperLead: { type: 'string' } },
                      description: '仅滑动变阻器必填。先从电阻丝 a 端、b 端和箭头尾的引线分别沿墨线追到一个同节点端子，填其 ID.端口；未引出填 open。aSide 指定 a 端方位，默认左。电路符号的一根箭头引线选 c 或 d 其一。仅在实物图上两个滑片接线柱都各有外接导线时，分别以 wiper 对应 c、secondWiperLead 对应 d。',
                    },
                    params: { type: 'object', properties: {
                      voltage: { type: 'number', description: '电动势 V。用给出的原图表读数与负载能唯一反推时也须填写。' },
                      internalResistance: { type: 'number', description: '电源或仪表的内阻 Ω。' },
                      resistance: { type: 'number', description: '电阻或表头的阻值 Ω。仅给出与表头内阻的比例时，以表头默认 10 Ω 为基准保持各阻值比例。' },
                      maxResistance: { type: 'number' }, maxCurrent: { type: 'number' }, ratedVoltage: { type: 'number' },
                    }, description: '按所问题干填写元件参数，单位为 V、Ω，表头满偏电流 maxCurrent 为 mA。' },
                    setting: componentFields.setting,
                  },
                },
              },
            },
            nets: {
              type: 'array',
              items: { type: 'array', minItems: 2, items: { type: 'string' } },
              description:
                '双端元件可按纸面方位直接写 ID.left/right/top/bottom，开关优先用方位。其余写 ID.a/b/c/d/e。变阻器 a/b 为电阻丝两端，c/d 为滑片。沿原图连续导线分组；开关即使闭合也分别记录两端。',
            },
            openSwitches: {
              type: 'array',
              items: { type: 'string' },
              description: '原图中断开的普通开关 ID；没有则留空数组。',
            },
            unwiredPins: { type: 'array', items: { type: 'string' }, description: '确实悬空的双端元件端子，填 ID.a/b。开关刀片间的断口属于符号内部，若两个端子都有引线，两端都须写入 nets。' },
            bridges: terminalFields.bridges,
            testPoints: terminalFields.testPoints,
            preciseLayout: { type: 'boolean', description: '仅当行序和跨线不足以表达几何位置时填 true，下一步用 edit_circuit 指定接点和转角。' },
          },
        },
      },
    },
  },
}

const answerOptions: ClientToolDefinition = {
  name: 'answer_uploaded_options',
  description:
    '看完逐图验图结果后提交最终解析。按原编号逐项说明是否符合题意，指出对应的通路、错接端子或与题意矛盾的现象。提交内容直接显示给学生。',
  input_schema: {
    type: 'object',
    required: ['options'],
    properties: {
      options: {
        type: 'array',
        items: {
          type: 'object',
          required: ['label', 'correct', 'reason'],
          properties: {
            label: { type: 'string' },
            correct: {
              type: 'boolean',
              description: '该选项是否满足题干的选择条件，包括“选错误的一项”等问法。',
            },
            reason: {
              type: 'string',
              description: '结合该图的实际接线或读数，解释为什么应该选或不选。',
            },
          },
        },
      },
      additionalAnswer: { type: 'string', description: '题目其他小问的解答，如有则填写。' },
    },
  },
}

export function visualPartRows(graph: CircuitGraph) {
  const parts = graph.parts
    .filter((p) => p.kind !== 'junction' && !p.auxiliary)
    .sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
  const rows: (typeof parts)[] = []
  for (const p of parts) {
    const last = rows.at(-1)
    if (last && p.y - last[0].y <= 24) {
      last.push(p)
    } else {
      rows.push([p])
    }
  }
  return rows.map(row => row.sort((a, b) => a.x - b.x || a.id.localeCompare(b.id)))
}

export function visualRows(graph: CircuitGraph): string[][] {
  return visualPartRows(graph).map(row => row.map(p => p.id))
}

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function observedComponent(raw: unknown) {
  if (!record(raw) || typeof raw.id !== 'string' || typeof raw.kind !== 'string' || !visibleKinds.includes(raw.kind)) {
    throw new Error('rows 中每个元件都需要 ID 和有效的 kind。')
  }
  const { id, kind, aSide, col, name, params, setting, leads, meterPolarity, boxCaption, sourceSymbol, excludeBurnout } = raw
  if (sourceSymbol !== undefined && (kind !== 'cell' || sourceSymbol !== 'plates' && sourceSymbol !== 'dc')) {
    throw new Error('sourceSymbol 仅用于电源；长短极板填 plates，圆圈直流源填 dc。')
  }
  if (excludeBurnout !== undefined && (kind !== 'lamp' || typeof excludeBurnout !== 'boolean')) {
    throw new Error('excludeBurnout 仅用于灯泡，请按题干填写是否排除烧毁。')
  }
  if (boxCaption !== undefined && (kind !== 'resistanceBox' || typeof boxCaption !== 'string' ||
      !boxCaption.includes('电阻箱') || boxCaption.length > 100)) {
    throw new Error('boxCaption 只用于题干点名的电阻箱，请填写指明该元件的题面短句。')
  }
  if (meterPolarity !== undefined && (meterPolarity !== 'unmarked' && meterPolarity !== 'specified' ||
      !polarityMeters.has(kind))) {
    throw new Error('meterPolarity 适用于电流表、电压表、表头，请填 unmarked 或 specified。')
  }
  const landmark = kind === 'cell' ? '电池长线正极' : kind === 'switch' ? '开关刀片固定支点' : '物理 a 端'
  if ((aSide !== undefined || kind === 'cell' || kind === 'switch') && !aSides.includes(aSide as ASide)) {
    throw new Error(`${id} 请按原图填写 ${landmark} 的 aSide：left、right、top 或 bottom。无法辨认请向学生追问。`)
  }
  if (col !== undefined && (!Number.isInteger(col) || (col as number) < 0 || (col as number) > 15)) {
    throw new Error(`${id} 的 col 须为 0–15 的整数。`)
  }
  if ((name !== undefined && typeof name !== 'string') || (params !== undefined && !record(params)) ||
      (setting !== undefined && !Number.isInteger(setting))) {
    throw new Error(`${id} 的 name 需要文字，params 需要参数对象，setting 需要整数。`)
  }
  return {
    id, kind, aSide: aSide as ASide | undefined, name, params, setting, leads, meterPolarity: meterPolarity as Piece['meterPolarity'], boxCaption,
    sourceSymbol: sourceSymbol as Piece['sourceSymbol'], excludeBurnout,
    ...(col !== undefined ? { col: col as number } : {}),
    ...(aSide === 'right' || aSide === 'top' ? { flipped: true } : {}),
    ...(aSide === 'top' || aSide === 'bottom' ? { rotation: 270 as const } : {}),
  }
}

function physicalPin(pin: unknown, parts?: ReturnType<typeof observedComponent>[]) {
  const match = typeof pin === 'string' && /^(.+)\.(left|right|top|bottom)$/.exec(pin)
  if (!match) {
    return pin
  }
  const part = parts?.find(p => p.id === match[1])
  const ports = part && portsFor(part.kind as Piece['kind'], part.rotation, part.flipped)
  const index = ports?.length === 2 ? ports.findIndex(p =>
    (p.x < 0 ? 'left' : p.x > 0 ? 'right' : p.y < 0 ? 'top' : 'bottom') === match[2]) : -1
  if (index < 0) {
    throw new Error(pin + ' 与原图元件朝向不符，方位端子只用于双端元件。')
  }
  return match[1] + (index === 0 ? '.a' : '.b')
}

function verifyRheostatLeads(id: string, leads: unknown, nets: string[][], testPoints: unknown, parts: ReturnType<typeof observedComponent>[]) {
  if (!record(leads)) {
    throw new Error(`${id} 请分别追踪电阻丝两端和滑片引线，填写 leads.fixedA、fixedB、wiper；悬空填 open。`)
  }
  const c = id + '.c', d = id + '.d'
  const twoLeads = leads.secondWiperLead !== undefined
  if (!twoLeads && nets.some(net => net.includes(c)) && nets.some(net => net.includes(d))) {
    throw new Error(`${id} 的滑片只记录了一根引线，同一根箭头用 .c 或 .d 其一。若实物上确实有两根独立导线，请分别追踪并填写 secondWiperLead。`)
  }
  const pinsByLead = { fixedA: [id + '.a'], fixedB: [id + '.b'], wiper: twoLeads ? [c] : [c, d],
    ...(twoLeads && { secondWiperLead: [d] }) }
  for (const [role, pins] of Object.entries(pinsByLead)) {
    const target = physicalPin(leads[role], parts)
    const groups = nets.filter(group => pins.some(pin => group.includes(pin)))
    const points = Array.isArray(testPoints) ? testPoints.filter(p => record(p) && pins.includes(p.pin as string)) : []
    const matches = target === 'open' ? !groups.length && !points.length : typeof target === 'string' &&
      (target.startsWith('@') ? points.some(p => p.label === target.slice(1)) :
        !pins.includes(target) && groups.some(group => group.includes(target)))
    if (!matches) {
      throw new Error(`${id} 的 ${role} 引线记录（${target}）与 nets 不符。请沿该端外侧的原图墨线复查，区分滑片引线、相邻绕线与悬空端。`)
    }
  }
}

type Diagram = {
  label: string
  region?: PhotoRegion
  rows: string[][]
  nets: string[][]
  openSwitches: string[]
  components?: ReturnType<typeof observedComponent>[]
  bridges?: unknown
  testPoints?: unknown
  rowGapRatio?: number
  referenceReadings?: (({ meter: string; value: number } | { meter: string; relativeTo: string; factor: number }) & { closedSwitches?: string[] })[]
  resistanceRatios?: { part: string; base: string; factor: number }[]
  preciseLayout?: boolean
}

type MeterEvidence = NonNullable<ReturnType<typeof printedParallelMeter>>

function verifyPrintedRheostat(diagram: Diagram, part: ReturnType<typeof observedComponent>, ink: PrintedRheostat,
  cells: Diagram['components']) {
  const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const
  const side = part.aSide ?? 'left'
  const pins = (at: string) => at === 'wiper' ? [part.id + '.c', part.id + '.d'] :
    [part.id + (at === side ? '.a' : '.b')]
  const connected = (a: string[], b: string[]) => diagram.nets.some(net => a.some(p => net.includes(p)) && b.some(p => net.includes(p)))
  const pointPins = Array.isArray(diagram.testPoints) ? diagram.testPoints.filter(record).map(p => p.pin) : []
  for (const [at, status] of Object.entries(ink.ends)) {
    if (at !== side && at !== opposite[side]) { throw new Error(part.id + ' 电阻框的长轴方向与 aSide 不符。') }
    const wired = pins(at).some(p => diagram.nets.some(net => net.includes(p)) || pointPins.includes(p))
    if (wired !== (status === 'wired')) {
      throw new Error(part.id + ' 的 ' + at + ' 固定端在原图上' + (status === 'open' ? '悬空' : '有外接线') +
        '。按电阻框端面纠正 leads 与 nets；若导线只到一支表笔，在 testPoints 填其 label、pin，在 leads 填 @标签。')
    }
  }
  for (const at of ink.wiperTies) {
    if (!connected(pins(at), pins('wiper'))) {
      throw new Error(part.id + ' 的滑片引线沿原图导线与 ' + at + ' 固定端相通，应归入同一节点。')
    }
  }
  const region = diagram.region
  if (cells?.length === 1 && region) {
    for (const hit of ink.battery) {
      if (hit.x < region[0] || hit.y < region[1] || hit.x > region[2] || hit.y > region[3]) { continue }
      const pole = cells[0].id + (hit.pole === '+' ? '.a' : '.b')
      if (!connected(pins(hit.pin), [pole])) {
        throw new Error(part.id + ' 的 ' + hit.pin + ' 引线与电源' + hit.pole + '极在原图上直接共点。按长短极板复核 nets 和各元件方向。')
      }
    }
  }
}

function readRegion(value: unknown, label: string): PhotoRegion {
  if (!Array.isArray(value) || value.length !== 4 ||
      !value.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1000) ||
      value[0] >= value[2] || value[1] >= value[3]) {
    throw new Error(`原图 ${label} 的图框 region 应为整张照片 0–1000 坐标的 [左,上,右,下]，请框全本图导线与元件。`)
  }
  return [value[0], value[1], value[2], value[3]]
}

function overlapFraction(a: PhotoRegion, b: PhotoRegion) {
  const width = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
  const height = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
  const area = (r: PhotoRegion) => (r[2] - r[0]) * (r[3] - r[1])
  return width * height / Math.min(area(a), area(b))
}

function verifyMeterPosition(label: string, evidence: MeterEvidence, offset: number) {
  const side = { left: '左方', right: '右方', above: '上方', below: '下方' }[evidence.meterPosition]
  const direction = evidence.meterPosition === 'right' || evidence.meterPosition === 'below' ? 1 : -1
  if (Math.sign(offset) !== direction) {
    throw new Error(`原图 ${label}：电源和电压表是两条独立并联支路。请复核行序和列位 col，电压表应在电池${side}。`)
  }
}

function verifyMeterReading(diagram: Diagram, evidence: MeterEvidence) {
  const { label, components, rows, nets } = diagram
  const problem = `原图 ${label}：电源和电压表是两条独立并联支路。`
  const cells = components?.filter(p => p.kind === 'cell'), meters = components?.filter(p => p.kind === 'voltmeter')
  if (!cells?.length || !meters?.length) {
    throw new Error(problem + '请用包含 id、kind、aSide 的元件对象逐行登记图中可辨认的电池和电压表。')
  }
  // The optical observation identifies two symbols, not their IDs in a multi-source or multi-meter circuit.
  if (cells.length > 1 || meters.length > 1) {
    return
  }
  const [cell] = cells, [meter] = meters
  const [first, second] = evidence.rails
  const cellSide = cell.aSide, meterSide = meter.aSide ?? 'left'
  if ((cellSide !== first && cellSide !== second) || (meterSide !== first && meterSide !== second)) {
    throw new Error(problem + `请按两支路实际朝向填写 ${cell.id}、${meter.id} 的 aSide（${first}/${second}），保留表的原始接法。`)
  }
  if (evidence.positiveSide && cellSide !== evidence.positiveSide) {
    throw new Error(problem + `电池 ${cell.id} 长极板在 ${evidence.positiveSide} 侧，请复核 aSide。`)
  }
  const firstCellPin = cell.id + (first === cellSide ? '.a' : '.b')
  const secondCellPin = cell.id + (first === cellSide ? '.b' : '.a')
  const firstMeterPin = meter.id + (first === meterSide ? '.a' : '.b')
  const secondMeterPin = meter.id + (first === meterSide ? '.b' : '.a')
  const firstNet = nets.find(net => net.includes(firstCellPin))
  const secondNet = nets.find(net => net.includes(secondCellPin))
  if (!firstNet?.includes(firstMeterPin) || !secondNet?.includes(secondMeterPin)) {
    throw new Error(problem + `请沿两条连续导线复核：${firstCellPin} 与 ${firstMeterPin} 直接共点，${secondCellPin} 与 ${secondMeterPin} 直接共点；开关两端分别登记。`)
  }
  const cellRow = rows.findIndex(row => row.includes(cell.id)), meterRow = rows.findIndex(row => row.includes(meter.id))
  let offset = meterRow - cellRow
  if (evidence.axis === 'vertical') {
    if (cellRow === meterRow) {
      offset = rows[cellRow].indexOf(meter.id) - rows[cellRow].indexOf(cell.id)
      if (cell.col !== undefined && meter.col !== undefined) {
        verifyMeterPosition(label, evidence, meter.col - cell.col)
      }
    } else {
      if (cell.col === undefined || meter.col === undefined) {
        throw new Error(problem + `跨行的 ${cell.id} 与 ${meter.id} 请分别填写明确的 col，保持原图的列位。`)
      }
      offset = meter.col - cell.col
    }
  }
  verifyMeterPosition(label, evidence, offset)
}

function netSignature(groups: string[][]) {
  return groups
    .map((group) => [...group].sort().join(','))
    .sort()
    .join('|')
}

export function drawingNets(graph: CircuitGraph) {
  const originalParts = graph.parts.filter((p) => !p.auxiliary)
  const originalWires = graph.wires.filter(
    (wire) => !isAuxiliaryWire(wire, graph.parts, graph.auxiliaryWires)
  )
  const devicePins = new Set(originalParts.filter((p) => p.kind !== 'junction').flatMap(terminals))
  const nets = new Map<string, string[]>()
  for (const [pin, node] of wireNodeGroups({ ...graph, parts: originalParts, wires: originalWires })) {
    if (!devicePins.has(pin)) {
      continue
    }
    const group = nets.get(node)
    if (group) {
      group.push(pin)
    } else {
      nets.set(node, [pin])
    }
  }
  return [...nets.values()].filter((group) => group.length > 1)
}

/** Source observations stay fixed while a drawing is checked and corrected. */
export class UploadedCircuits {
  private diagrams: Diagram[] = []
  private choice = false
  private drawn = false
  private readonly inquiry: boolean
  photoCheck?: PhotoDrawingCheck
  regionMeter?: (region: PhotoRegion) => ReturnType<typeof printedParallelMeter>
  regionLayout?: (region: PhotoRegion) => PrintedLayout | undefined
  regionResistors?: (region: PhotoRegion) => { rheostats: PrintedRheostat[]; fixed: PrintedFixed[] }
  printedCells: PrintedCell[] = []
  openBlades: OpenBlade[] = []
  printedRheostats: PrintedRheostat[] = []
  plainResistors: PrintedFixed[] = []
  checkMeterPolarity = false
  checkProblemReadings = false
  private readonly confirmedMeters = new Map<string, { region: PhotoRegion; evidence: MeterEvidence }>()
  constructor(inquiry: boolean) {
    this.inquiry = inquiry
  }

  get isChoice() {
    return this.choice
  }
  layoutFor(index: number) {
    const region = this.diagrams[index]?.region
    const layout = region && this.regionLayout?.(region)
    if (!layout || !region) {
      return undefined
    }
    const [left, top, right, bottom] = region
    const anchors = [
      ...this.printedCells.map(p => ({ ...p, kind: 'cell' as const })),
      ...this.openBlades.map(p => ({ ...p, kind: 'switch' as const })),
      ...this.plainResistors.map(p => ({ ...p, kind: 'resistor' as const })),
      ...this.printedRheostats.map(p => ({ ...p, kind: 'rheostat' as const })),
    ].filter(p => p.x >= left && p.x <= right && p.y >= top && p.y <= bottom)
    const local = layout.anchors ?? []
    return { ...layout, anchors: [...local, ...anchors.filter(p => !local.some(mark => mark.kind === p.kind))] }
  }
  get needsAnswer() {
    return this.choice && this.drawn && !this.inquiry
  }
  get awaitingRead() {
    return this.diagrams.length === 0
  }
  get awaitingDrawing() {
    return this.diagrams.length > 0 && !this.drawn
  }

  discardRejectedReading() {
    this.diagrams = []
    this.choice = false
  }

  tools(available: ClientToolDefinition[]) {
    if (this.awaitingRead) {
      return [readSource]
    }
    const allowed = available.filter((tool) => this.allows(tool.name))
    return this.needsAnswer ? [...allowed, answerOptions] : allowed
  }

  allows(name: string): boolean {
    if (this.awaitingRead) {
      return name === readSource.name
    }
    if (name === answerOptions.name) {
      return this.needsAnswer
    }
    if (name === 'compose_circuits') {
      return this.diagrams.length > 1
    }
    if (name === 'compose_circuit' || name === 'edit_circuit') {
      return this.diagrams.length === 1
    }
    if (!this.drawn) {
      return false
    }
    return (
      name === 'verify_circuit' ||
      name === 'explain_fault' ||
      (this.inquiry && (name === 'set_inquiry_prompt' || name === 'highlight_clue'))
    )
  }

  private verifyRegions(diagrams: Diagram[]) {
    const probe = this.regionMeter
    if (!probe || (diagrams.length === 1 && !this.confirmedMeters.size)) {
      return
    }
    for (const label of this.confirmedMeters.keys()) {
      if (diagrams.length < 2 || !diagrams.some(d => d.label === label)) {
        throw new Error(`请保留原图 ${label} 及各选项图框，按原编号重读全部电路。`)
      }
    }
    const regions = diagrams.map(d => d.region)
    for (let i = 0; i < regions.length; i++) {
      const region = regions[i]
      if (!region) {
        continue
      }
      for (let j = 0; j < i; j++) {
        const other = regions[j]
        if (other && overlapFraction(region, other) > 0.5) {
          throw new Error(`原图 ${diagrams[i].label} 和 ${diagrams[j].label} 的图框大面积重叠，请分别框选各自完整电路。`)
        }
      }
    }
    for (const [i, region] of regions.entries()) {
      if (!region) {
        continue
      }
      const label = diagrams[i].label
      const known = this.confirmedMeters.get(label)
      if (known) {
        if (overlapFraction(known.region, region) < 0.5) {
          throw new Error(`原图 ${label} 的图框移离已核实的电路，请在原位置重读接线。`)
        }
        continue
      }
      // A tight model crop may clip the outer wire by a few pixels. Never enlarge into another option.
      const dx = (region[2] - region[0]) * 0.06, dy = (region[3] - region[1]) * 0.06
      const padded: PhotoRegion = [Math.max(0, region[0] - dx), Math.max(0, region[1] - dy),
        Math.min(1000, region[2] + dx), Math.min(1000, region[3] + dy)]
      const evidence = probe(region) ?? (regions.some((r, j) => j !== i && r && overlapFraction(r, padded) > 0)
        ? undefined : probe(padded))
      if (evidence) {
        this.confirmedMeters.set(label, { region, evidence })
      }
    }
    const mentionsMeter = diagrams.some(d => d.components
      ? d.components.some(p => p.kind === 'voltmeter')
      : d.rows.some(row => row.some(id => /^V\d*$/i.test(id))))
    if (mentionsMeter || this.confirmedMeters.size) {
      for (const d of diagrams) {
        if (!d.region) {
          throw new Error(`原图 ${d.label} 缺少图框 region，请分别框选各幅图的完整导线与元件。`)
        }
      }
    }
    for (const diagram of diagrams) {
      const known = this.confirmedMeters.get(diagram.label)
      if (known) {
        verifyMeterReading(diagram, known.evidence)
      }
    }
  }

  read(input: Record<string, unknown>) {
    const { diagrams, choice } = input
    if (
      typeof choice !== 'boolean' ||
      !Array.isArray(diagrams) ||
      diagrams.length < (choice ? 2 : 1) ||
      diagrams.length > 6
    ) {
      throw new Error('请登记题面全部独立电路图；图形选择题至少两幅，单题最多六幅。')
    }
    const observations = diagrams.map((d: unknown): Diagram => {
      if (
        !record(d) ||
        typeof d.label !== 'string' ||
        !d.label.trim() ||
        d.label.trim().length > 60 ||
        !Array.isArray(d.rows) ||
        !d.rows.length ||
        d.rows.length > 16 ||
        !d.rows.every(row => Array.isArray(row) && row.length)
      ) {
        throw new Error('每幅原图需要图号和从上到下、从左到右的元件行序。')
      }
      const structured = typeof d.rows[0][0] !== 'string'
      const componentRows = structured ? d.rows.map((row: unknown[]) => row.map(observedComponent)) : undefined
      const components = componentRows?.flat()
      if (this.checkProblemReadings && !choice && components?.some(p =>
        p.kind === 'lamp' && p.params?.ratedVoltage !== undefined && p.excludeBurnout === undefined)) {
        throw new Error('请查所问题干对灯泡的假设，为每个已知额定电压的灯填写 excludeBurnout。明确不会烧坏填 true，题面没有此条件填 false。')
      }
      const resistanceRatios = d.resistanceRatios
      if (resistanceRatios === undefined && this.checkProblemReadings && !choice && diagrams.length === 1 &&
          components?.some(p => p.kind === 'galvanometer' || p.kind === 'cell') && components.some(p => p.kind === 'resistor')) {
        throw new Error('核对题干是否给出定值电阻与电源内阻 r、表头内阻的相等或倍数关系，逐项写入 resistanceRatios，未给出填 []。')
      }
      if (resistanceRatios !== undefined && (!Array.isArray(resistanceRatios) || resistanceRatios.length > 80 ||
          !resistanceRatios.every(r => record(r) && r.part !== r.base && typeof r.factor === 'number' &&
            Number.isFinite(r.factor) && r.factor > 0 && [r.part, r.base].every(id =>
              components?.some(p => p.id === id && ['resistor', 'galvanometer', 'cell', 'lamp', 'rheostat'].includes(p.kind)))))) {
        throw new Error('resistanceRatios 每项须为 {part, base, factor}，使用两个不同的电阻、灯、滑变、表头或电源 ID，倍数须大于零。')
      }
      if (d.referenceReadings === undefined && this.checkProblemReadings && !choice && diagrams.length === 1 &&
          components?.some(p => p.kind === 'voltmeter' || p.kind === 'ammeter')) {
        throw new Error('把题设中给出的表读数和比例写入 referenceReadings。某组开关操作对应的读数附上 closedSwitches，保持原图开关位置。没有已知读数才填 []。')
      }
      const referenceReadings = d.referenceReadings
      if (referenceReadings !== undefined && (!Array.isArray(referenceReadings) || referenceReadings.length > 80 ||
          !referenceReadings.every(r => {
            if (!record(r)) {
              return false
            }
            const meter = components?.find(p => p.id === r.meter)
            if (!meter || !['voltmeter', 'ammeter'].includes(meter.kind)) {
              return false
            }
            if (r.closedSwitches !== undefined && (!Array.isArray(r.closedSwitches) ||
                new Set(r.closedSwitches).size !== r.closedSwitches.length ||
                !r.closedSwitches.every(id => components?.some(p => p.id === id && p.kind === 'switch')))) {
              return false
            }
            if (r.value !== undefined) {
              return Number.isFinite(r.value) && r.relativeTo === undefined && r.factor === undefined
            }
            return r.relativeTo !== r.meter && typeof r.factor === 'number' && Number.isFinite(r.factor) && r.factor > 0 &&
              components?.some(p => p.id === r.relativeTo && p.kind === meter.kind)
          }))) {
        throw new Error('referenceReadings 须填写 {meter,value} 或 {meter,relativeTo,factor}，后者为两块同类表正读数的比例。')
      }
      if (this.checkMeterPolarity && !choice && components?.some(part =>
        polarityMeters.has(part.kind) && !part.meterPolarity)) {
        throw new Error('请逐表记录 meterPolarity：只印圆圈 A/V、题意也未指定极性填 unmarked；题面标明端子极性或反接填 specified。')
      }
      const rows: string[][] = componentRows?.map(row => row.map(part => part.id)) ?? d.rows
      const ids = rows.flat()
      if (!ids.every(id => typeof id === 'string' && /^[A-Za-z][\w-]{0,35}$/.test(id))) {
        throw new Error('rows 中的元件 ID 需要以英文字母开头，每件最多 36 个字符。')
      }
      if (ids.length > 80 || new Set(ids).size !== ids.length) {
        throw new Error('同一原图内的元件 ID 必须唯一，最多 80 件。')
      }
      const nets = Array.isArray(d.nets)
        ? d.nets.map(group => Array.isArray(group) ? group.map(pin => physicalPin(pin, components)) : group)
        : d.nets
      if (
        !Array.isArray(nets) ||
        nets.length > 180 ||
        !nets.every(
          (group) =>
            Array.isArray(group) &&
            group.length >= 2 &&
            group.length <= 180 &&
            group.every(
              (pin) =>
                typeof pin === 'string' && /\.[a-e]$/.test(pin) && ids.includes(pin.slice(0, -2))
            )
        )
      ) {
        throw new Error('请沿原图导线分组登记元件的物理端子，如 L1.a、L2.b。')
      }
      const pins = nets.flat()
      if (new Set(pins).size !== pins.length) {
        throw new Error('同一个端子只能出现在一个原图节点中。')
      }
      if (this.checkProblemReadings && !choice && components?.some(p => p.kind === 'switch') && components.some(p => p.kind === 'cell')) {
        const missing = components.filter(p => portsFor(p.kind as Piece['kind'], p.rotation, p.flipped).length === 2)
          .flatMap(p => [p.id + '.a', p.id + '.b']).filter(pin => !pins.includes(pin))
        const free = d.unwiredPins ?? []
        if (!Array.isArray(free) || free.some(pin => !missing.includes(pin)) || missing.some(pin => !free.includes(pin))) {
          throw new Error('沿这些未接端子复查原图：' + missing.join('、') + '。面对面的两端间一段直导线也要写成一个 net；确实无引线的端子逐个写入 unwiredPins。')
        }
      }
      // P printed beside a wired slider labels its moving contact. The symbol already carries that label.
      const testPoints = Array.isArray(d.testPoints) ? d.testPoints.filter(point => {
        if (!record(point) || point.label !== 'P' || typeof point.pin !== 'string' || !pins.includes(point.pin)) {
          return true
        }
        return !components?.some(p => p.kind === 'rheostat' && [p.id + '.c', p.id + '.d'].includes(point.pin as string))
      }) : d.testPoints
      components?.forEach(part => {
        if (part.kind === 'rheostat') {
          verifyRheostatLeads(part.id, part.leads, nets, d.testPoints, components)
        }
      })
      const switchIds = components?.filter(p => p.kind === 'switch').map(p => p.id) ?? ids
      const openSwitches = !structured && d.openSwitches === undefined ? [] : d.openSwitches
      if (!Array.isArray(openSwitches) || new Set(openSwitches).size !== openSwitches.length ||
          !openSwitches.every((id) => switchIds.includes(id))) {
        throw new Error('openSwitches 填原图断开的普通开关 ID，没有则填 []。')
      }
      if (this.openBlades.length && switchIds.length > 1 && openSwitches.length < switchIds.length && components) {
        const [l, t, r, b] = readRegion(d.region, d.label)
        const blades = this.openBlades.filter(p => p.x >= l && p.x <= r && p.y >= t && p.y <= b)
        for (const axis of ['horizontal', 'vertical'] as const) {
          const switches = components.filter(p => p.kind === 'switch' && (p.rotation === 270) === (axis === 'vertical'))
          const marks = blades.filter(blade => blade.axis === axis)
          if (switches.length && marks.length === switches.length && switches.some(p => !openSwitches.includes(p.id))) {
            throw new Error('本图' + (axis === 'horizontal' ? '横向' : '竖向') + '开关对应的刀片间隙共 ' + marks.length +
              ' 处（整页千分坐标 ' + marks.map(p => p.x + ',' + p.y).join('；') + '）。请按印刷图登记 openSwitches；题干所述闭合操作填入读数的 closedSwitches。')
          }
        }
      }
      if (structured && (!Array.isArray(d.bridges) || (d.preciseLayout !== undefined && typeof d.preciseLayout !== 'boolean'))) {
        throw new Error('bridges 填可见的同行跨线，没有则填 []；需另按坐标绘图时填 preciseLayout:true。')
      }
      if (structured && input.drawing !== undefined) {
        throw new Error('rows 已包含元件，请直接提交本次读图记录。')
      }
      return {
        label: d.label.trim(), rows, nets, openSwitches,
        ...(referenceReadings && { referenceReadings }),
        ...(resistanceRatios && { resistanceRatios }),
        ...(d.region !== undefined ? { region: readRegion(d.region, d.label) } : {}),
        ...(components && { components, bridges: d.bridges, preciseLayout: d.preciseLayout === true }),
        ...(testPoints !== undefined && { testPoints }),
        ...(this.photoCheck && diagrams.length === 1 && typeof d.rowGapRatio === 'number' && { rowGapRatio: d.rowGapRatio }),
      }
    })
    if (new Set(observations.map((d) => d.label)).size !== observations.length) {
      throw new Error('原图图号重复。')
    }
    for (const diagram of observations) {
      const cells = diagram.components?.filter(p => p.kind === 'cell')
      const boxes = diagram.components?.filter(p => p.kind === 'resistanceBox')
      const measured = diagram.region && this.regionResistors?.(diagram.region)
      const fixedMarks = measured?.fixed ?? this.plainResistors
      const sliderMarks = measured?.rheostats ?? this.printedRheostats
      if (boxes?.length && fixedMarks.length && diagram.components) {
        if (!diagram.region) { throw new Error('请填写本图的整页 region，以便核对普通电阻和电阻箱。') }
        const [l, t, r, b] = diagram.region
        const plain = fixedMarks.filter(p => p.x >= l && p.x <= r && p.y >= t && p.y <= b)
        const other = diagram.components.filter(p => ['resistor', 'rheostat', 'thermistor', 'photoresistor'].includes(p.kind))
        if (plain.length > other.length + boxes.filter(p => p.boxCaption).length && plain.length <= other.length + boxes.length) {
          throw new Error('原图检测到 ' + plain.length + ' 个双端普通电阻框。请核对各自的调节箭头：普通或待测定值电阻填 resistor，只有电阻箱才填 resistanceBox。若题干明确把无箭头符号指定为电阻箱，在对应元件的 boxCaption 抄出原文。')
        }
      }
      const rheostats = diagram.components?.filter(p => p.kind === 'rheostat')
      if ((sliderMarks.length || this.regionResistors) && rheostats?.length === 1) {
        if (!diagram.region) { throw new Error('请填写本图的整页 region，以核对滑片与固定端引线。') }
        const [l, t, r, b] = diagram.region
        const matches = sliderMarks.filter(p => p.x >= l && p.x <= r && p.y >= t && p.y <= b)
        if (matches.length === 1) { verifyPrintedRheostat(diagram, rheostats[0], matches[0], cells) }
      }
      if (!this.printedCells.length || cells?.length !== 1) {
        continue
      }
      if (!diagram.region) {
        throw new Error('请填写本图在整页原照上的 region，以便核对电源的长短极板。')
      }
      const [left, top, right, bottom] = diagram.region
      const inside = (p: {x: number; y: number}) => p.x >= left && p.x <= right && p.y >= top && p.y <= bottom
      const all = this.printedCells.filter(inside)
      const horizontal = (side: string | undefined) => side === 'left' || side === 'right'
      const matches = all.length > 1 ? all.filter(c => horizontal(c.positive) === horizontal(cells[0].aSide)) : all
      if (matches.length === 1 && cells[0].aSide !== matches[0].positive) {
        throw new Error(`${diagram.label} 的电池长极板在 ${matches[0].positive}。请按长线为正极复核 aSide 和 nets 中电池的两个端子，保持原图外部导线位置。`)
      }
      if (matches.length === 1) {
        cells[0].sourceSymbol = 'plates'
      }
      const fixed = diagram.components?.filter(p => p.kind === 'resistor')
      const marks = fixedMarks.filter(inside)
      if (fixed?.length === 1 && marks.length === 1 && matches.length === 1) {
        for (const hit of marks[0].battery.filter(c => c.x === matches[0].x && c.y === matches[0].y)) {
          const pin = fixed[0].id + (hit.pin === (fixed[0].aSide ?? 'left') ? '.a' : '.b')
          const pole = cells[0].id + (hit.pole === '+' ? '.a' : '.b')
          if (!diagram.nets.some(group => group.includes(pin) && group.includes(pole))) {
            throw new Error(fixed[0].id + ' 的 ' + hit.pin + ' 引线在原图上与电源' + hit.pole + '极共点。请保留元件方向并核对两个电源端子的 nets。')
          }
        }
      }
    }
    this.verifyRegions(observations)
    this.diagrams = observations
    this.choice = choice
    return {
      diagrams: observations,
      next:
        observations.length === 1
          ? '按已记录的元件行序、原图端子接线与开关初态画图。复杂走线可用 edit_circuit 指定接点与转角。'
          : '用 compose_circuits 一次画齐，依次用原图图号作为 title。保留每个选项的接线与故障，收到验图结果再判读。',
    }
  }

  acceptDrawing(graphs: CircuitGraph[]) {
    if (graphs.length !== this.diagrams.length) {
      throw new Error('应一次画齐原图 ' + this.diagrams.map((d) => d.label).join('、'))
    }
    graphs = graphs.map((g, i) => {
      const { label, rows, nets, openSwitches, components } = this.diagrams[i]
      const annotations = new Map(components?.filter(p => p.sourceSymbol || p.excludeBurnout || p.meterPolarity).map(p => [p.id, p]))
      if (annotations.size) {
        g = { ...g, parts: g.parts.map(part => {
          const seen = annotations.get(part.id)
          return seen ? { ...part, ...(seen.sourceSymbol && { sourceSymbol: seen.sourceSymbol }),
            ...(seen.meterPolarity && { meterPolarity: seen.meterPolarity }),
            ...(seen.excludeBurnout && { excludeBurnout: true }) } : part
        }) }
      }
      const region = this.diagrams[i].region
      if (region && components && this.openBlades.length) {
        const switches = components.filter(p => p.kind === 'switch' && openSwitches.includes(p.id))
        const marks = this.openBlades.filter(m => m.x >= region[0] && m.x <= region[2] && m.y >= region[1] && m.y <= region[3])
        const below = switches.filter(p => {
          const matches = marks.filter(m => m.hinge === p.aSide)
          return matches.length === 1 && matches[0].bladeBelow && switches.filter(s => s.aSide === p.aSide).length === 1
        }).map(p => p.id)
        if (below.length) {
          g = { ...g, parts: g.parts.map(p => below.includes(p.id) ? { ...p, bladeBelow: true } : p) }
        }
      }
      if (graphs.length > 1 && g.title !== label) {
        throw new Error('第 ' + (i + 1) + ' 图的 title 应为 ' + label)
      }
      if (JSON.stringify(visualRows(g)) !== JSON.stringify(rows)) {
        // The model can split slightly staggered symbols into separate rows on the same paper rail.
        const parts = g.parts.filter(p => p.kind !== 'junction' && !p.auxiliary)
        const paper = this.layoutFor(i)
        const measured = paper && placePrintedParts(parts, paper)
        if (!measured || !parts.every(p => {
          const center = measured.centers.get(p.id)
          return center && Math.abs(center.x - p.x) <= 2 && Math.abs(center.y - p.y) <= 2
        })) {
          throw new Error(label + ' 的元件排布与读图记录不符，应为 ' + JSON.stringify(rows))
        }
      }
      for (const seen of components ?? []) {
        const part = g.parts.find(p => p.id === seen.id)
        if (part?.kind !== seen.kind) {
          throw new Error(`${label} 的 ${seen.id} 类型应为 ${seen.kind}。`)
        }
        if (seen.aSide && (Boolean(part.flipped) !== Boolean(seen.flipped) || part.rotation !== seen.rotation)) {
          throw new Error(`${label} 的 ${seen.id} 朝向与读图记录不符，物理 a 端应朝 ${seen.aSide}。`)
        }
      }
      if (netSignature(drawingNets(g)) !== netSignature(nets)) {
        throw new Error(label + ' 的物理端子接线与原图记录不一致，应为 ' + JSON.stringify(nets))
      }
      const unmarked = components?.filter(p => p.meterPolarity === 'unmarked')
      const ratios = this.diagrams[i].resistanceRatios
      if (ratios?.length) {
        const ohms = new Map(g.parts.map(p => [p.id, resolvedParams(p)[p.kind === 'cell' ? 'internalResistance' : p.kind === 'rheostat' ? 'maxResistance' : 'resistance']]))
        for (const { part, base, factor } of ratios) {
          const actual = ohms.get(part), reference = ohms.get(base)
          if (actual === undefined || reference === undefined || actual <= 0 || reference <= 0 || Math.abs(actual - reference * factor) > 1e-6 * Math.max(1, actual)) {
            throw new Error(`题设 ${part} 的阻值是 ${base} 的 ${factor} 倍。按比例填写电源 internalResistance、滑变 maxResistance 或该元件 resistance，保留已知阻值。`)
          }
        }
      }
      const references = this.diagrams[i].referenceReadings
      const initial = unmarked?.length || references?.length ? inspectCircuit(g) : undefined
      if (references?.length && initial) {
        for (const reading of references) {
          const { meter } = reading
          const { closedSwitches } = reading
          const state = closedSwitches ? inspectCircuit({ ...g, parts: g.parts.map(p =>
            p.kind === 'switch' ? { ...p, closed: closedSwitches.includes(p.id) } : p) }) : initial
          const metric = state.metrics.get(meter)
          const isVoltage = components?.some(p => p.id === meter && p.kind === 'voltmeter')
          const field = isVoltage ? 'signedVoltage' : 'signedCurrent'
          const shown = metric?.[field]
          if ('relativeTo' in reading) {
            const other = state.metrics.get(reading.relativeTo)?.[field]
            if (shown === undefined || other === undefined || Math.abs(other) < 1e-9 ||
                Math.abs(Math.abs(shown / other) - reading.factor) > reading.factor * 0.01) {
              throw new Error(`题设要求 ${meter} 与 ${reading.relativeTo} 的读数之比为 ${reading.factor}。请复核滑片位置、支路接线和演示参数，使同一次仿真满足此比例。`)
            }
            continue
          }
          const { value } = reading
          if (shown === undefined || Math.abs(shown - value) > Math.max(1e-6, Math.abs(value) * 0.01)) {
            const condition = reading.closedSwitches ? '在闭合开关 [' + reading.closedSwitches.join('、') + '] 时' : '的原图'
            throw new Error(`${meter} ${condition}读数为 ${value} ${isVoltage ? 'V' : 'A'}，仿真显示 ${metric?.meterDisplay ?? '无读数'}。复查元件参数及接线，画布保留图面初态。`)
          }
        }
      }
      if (initial && unmarked?.length && !this.choice && g.parts.filter(p => p.kind === 'cell').length === 1 &&
          !g.parts.some(p => p.kind === 'ac')) {
        const closed = g.parts.some(p => p.kind === 'switch' && !p.closed)
          ? inspectCircuit({ ...g, parts: g.parts.map(p => p.kind === 'switch' ? { ...p, closed: true } : p) })
          : initial
        const reversed = unmarked.filter(p => {
          const initialReading = initial.meters.get(p.id)
          return (initialReading === '反向偏转' || initialReading === '正向偏转' || initialReading === '有电压'
            ? initialReading : closed.meters.get(p.id)) === '反向偏转'
        })
        if (reversed.length) {
          throw new Error('仿真核对发现未标极性的 ' + reversed.map(p => p.id).join('、') +
            ' 反向偏转。仅对这些表同时翻转 aSide、互换 nets 及引线记录中该表的 .a/.b，维持纸面两侧接线、开关和电源不动。')
        }
      }
      const known = this.confirmedMeters.get(label)
      if (known) {
        const cells = g.parts.filter(p => !p.auxiliary && p.kind === 'cell')
        const meters = g.parts.filter(p => !p.auxiliary && p.kind === 'voltmeter')
        if (cells.length === 1 && meters.length === 1) {
          const offset = known.evidence.axis === 'vertical' ? meters[0].x - cells[0].x : meters[0].y - cells[0].y
          verifyMeterPosition(label, known.evidence, offset)
        }
      }
      const open = g.parts.filter((p) => p.kind === 'switch' && !p.closed).map((p) => p.id)
      if (netSignature([open]) !== netSignature([openSwitches])) {
        throw new Error(
          label + ' 的开关初态与原图不符，断开的开关为 ' + JSON.stringify(openSwitches)
        )
      }
      return g
    })
    if (graphs.length === 1 && this.photoCheck) {
      try {
        this.photoCheck.verify(graphs[0])
      } catch (error) {
        if (!this.drawn) {
          this.discardRejectedReading()
        }
        throw error
      }
    }
    this.drawn = true
    return graphs
  }

  answer(input: Record<string, unknown>): string {
    const { options, additionalAnswer } = input
    if (!Array.isArray(options) || options.length !== this.diagrams.length) {
      throw new Error('请逐项给出全部选项的判断和原因。')
    }
    const lines = this.diagrams.map(({ label }, i) => {
      const item: unknown = options[i]
      if (
        !record(item) ||
        item.label !== label ||
        typeof item.correct !== 'boolean' ||
        typeof item.reason !== 'string' ||
        !item.reason.trim()
      ) {
        throw new Error('请给出 ' + label + ' 的选择判断和具体接线依据。')
      }
      return '**' + label + '（' + (item.correct ? '应选' : '不选') + '）**　' + item.reason.trim()
    })
    if (additionalAnswer !== undefined && typeof additionalAnswer !== 'string') {
      throw new Error('补充解答应为文字。')
    }
    if (additionalAnswer?.trim()) {
      lines.push(additionalAnswer.trim())
    }
    return lines.join('\n\n')
  }
}
