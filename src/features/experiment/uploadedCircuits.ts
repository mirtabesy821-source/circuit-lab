import type { ClientToolDefinition } from '../../services/api/types.js'
import { isAuxiliaryWire, terminals, type CircuitGraph } from './editorGraph.js'
import { wireNodeGroups } from './inspectCircuit.js'
import { terminalFields } from './terminalCircuit.js'
import type { PhotoDrawingCheck } from './checkPrintedWiring.js'

const componentFields = terminalFields.components.items.properties
const visibleKinds = componentFields.kind.enum.filter(kind => kind !== 'junction')
const aSides = ['left', 'right', 'top', 'bottom'] as const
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
                    aSide: { type: 'string', enum: [...aSides], description: '物理 a 端在纸面的方位。电池必填长线正极所在侧，普通开关必填刀片固定支点所在侧，竖放元件均应标注 top 或 bottom。' },
                    col: componentFields.col,
                    name: componentFields.name,
                    params: { type: 'object', description: '仅填写照片标明的参数，如 voltage、resistance。值缺失或模糊时省略。' },
                    setting: componentFields.setting,
                  },
                },
              },
            },
            nets: {
              type: 'array',
              items: { type: 'array', minItems: 2, items: { type: 'string' } },
              description:
                '从原图沿导线追踪，用 ID.a/b/c/d/e 抄录每组直接共点的物理端子（滑动变阻器 a/b 为电阻丝两端，c/d 接滑片 P，滑片若接上/下母线须与对应端头同组）。开关即使闭合也分别记录两端，悬空端省略；保留短接和反接。',
            },
            openSwitches: {
              type: 'array',
              items: { type: 'string' },
              description: '原图中断开的普通开关 ID；没有则留空数组。',
            },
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

export function visualRows(graph: CircuitGraph): string[][] {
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
  return rows.map((row) =>
    row.sort((a, b) => a.x - b.x || a.id.localeCompare(b.id)).map((p) => p.id)
  )
}

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function observedComponent(raw: unknown) {
  if (!record(raw) || typeof raw.id !== 'string' || typeof raw.kind !== 'string' || !visibleKinds.includes(raw.kind)) {
    throw new Error('rows 中每个元件都需要 ID 和有效的 kind。')
  }
  const { id, kind, aSide, col, name, params, setting } = raw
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
    id, kind, aSide: aSide as ASide | undefined, name, params, setting,
    ...(col !== undefined ? { col: col as number } : {}),
    ...(aSide === 'right' || aSide === 'top' ? { flipped: true } : {}),
    ...(aSide === 'top' || aSide === 'bottom' ? { rotation: 270 as const } : {}),
  }
}

type Diagram = {
  label: string
  rows: string[][]
  nets: string[][]
  openSwitches: string[]
  components?: ReturnType<typeof observedComponent>[]
  bridges?: unknown
  testPoints?: unknown
  rowGapRatio?: number
  preciseLayout?: boolean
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
  constructor(inquiry: boolean) {
    this.inquiry = inquiry
  }

  get isChoice() {
    return this.choice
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
      const rows: string[][] = componentRows?.map(row => row.map(part => part.id)) ?? d.rows
      const ids = rows.flat()
      if (!ids.every(id => typeof id === 'string' && /^[A-Za-z][\w-]{0,35}$/.test(id))) {
        throw new Error('rows 中的元件 ID 需要以英文字母开头，每件最多 36 个字符。')
      }
      if (ids.length > 80 || new Set(ids).size !== ids.length) {
        throw new Error('同一原图内的元件 ID 必须唯一，最多 80 件。')
      }
      if (
        !Array.isArray(d.nets) ||
        d.nets.length > 180 ||
        !d.nets.every(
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
      const pins = d.nets.flat()
      if (new Set(pins).size !== pins.length) {
        throw new Error('同一个端子只能出现在一个原图节点中。')
      }
      const switchIds = components?.filter(p => p.kind === 'switch').map(p => p.id) ?? ids
      const openSwitches = !structured && d.openSwitches === undefined ? [] : d.openSwitches
      if (!Array.isArray(openSwitches) || new Set(openSwitches).size !== openSwitches.length ||
          !openSwitches.every((id) => switchIds.includes(id))) {
        throw new Error('openSwitches 填原图断开的普通开关 ID，没有则填 []。')
      }
      if (structured && (!Array.isArray(d.bridges) || (d.preciseLayout !== undefined && typeof d.preciseLayout !== 'boolean'))) {
        throw new Error('bridges 填可见的同行跨线，没有则填 []；需另按坐标绘图时填 preciseLayout:true。')
      }
      if (structured && input.drawing !== undefined) {
        throw new Error('rows 已包含元件，请直接提交本次读图记录。')
      }
      return {
        label: d.label.trim(), rows, nets: d.nets, openSwitches,
        ...(components && { components, bridges: d.bridges, preciseLayout: d.preciseLayout === true }),
        ...(d.testPoints !== undefined && { testPoints: d.testPoints }),
        ...(this.photoCheck && diagrams.length === 1 && typeof d.rowGapRatio === 'number' && { rowGapRatio: d.rowGapRatio }),
      }
    })
    if (new Set(observations.map((d) => d.label)).size !== observations.length) {
      throw new Error('原图图号重复。')
    }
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
    graphs.forEach((g, i) => {
      const { label, rows, nets, openSwitches, components } = this.diagrams[i]
      if (graphs.length > 1 && g.title !== label) {
        throw new Error('第 ' + (i + 1) + ' 图的 title 应为 ' + label)
      }
      if (JSON.stringify(visualRows(g)) !== JSON.stringify(rows)) {
        throw new Error(label + ' 的元件排布与读图记录不符，应为 ' + JSON.stringify(rows))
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
      const open = g.parts.filter((p) => p.kind === 'switch' && !p.closed).map((p) => p.id)
      if (netSignature([open]) !== netSignature([openSwitches])) {
        throw new Error(
          label + ' 的开关初态与原图不符，断开的开关为 ' + JSON.stringify(openSwitches)
        )
      }
    })
    if (graphs.length === 1 && this.photoCheck) {
      try {
        this.photoCheck.verify(graphs[0])
      } catch (error) {
        if (!this.drawn) this.discardRejectedReading()
        throw error
      }
    }
    this.drawn = true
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
