import type { ClientToolDefinition } from '../../services/api/types.js'
import { terminals, type CircuitGraph } from './editorGraph.js'
import { wireNodeGroups } from './inspectCircuit.js'
import { terminalFields } from './terminalCircuit.js'

const readSource: ClientToolDefinition = {
  name: 'read_uploaded_circuits',
  description:
    '画图前先看整页，按阅读顺序登记每幅独立电路的原编号和元件位置。四个图形选项请登记四幅，包括错接的选项。仪表读数图、文字选项不算独立电路。暂不解题。接点或题图无法辨认时向学生追问。',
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
          required: ['label', 'rows', 'nets'],
          properties: {
            label: { type: 'string', description: '原题图号，如 A、乙。没有图号时按顺序命名。' },
            rows: {
              type: 'array',
              items: { type: 'array', items: { type: 'string' } },
              description:
                '从上到下逐行写元件 ID，每行从左到右；不列导线接点。无编号元件先给定稳定的英文 ID，画图时沿用。',
            },
            nets: {
              type: 'array',
              items: { type: 'array', minItems: 2, items: { type: 'string' } },
              description:
                '从原图沿导线追踪，用 ID.a/b/c/d/e 抄录每组直接共点的物理端子。开关即使闭合也分别记录两端，悬空端省略；保留短接和反接。',
            },
            openSwitches: {
              type: 'array',
              items: { type: 'string' },
              description: '原图中断开的普通开关 ID；没有则留空数组。',
            },
          },
        },
      },
      drawing: {
        type: 'object',
        required: ['title', 'components'],
        properties: {
          title: { type: 'string' },
          components: {
            type: 'array',
            description: '按 diagrams.rows 的顺序列出元件；只补充可见的朝向、标值或档位。',
            items: {
              ...terminalFields.components.items,
              properties: {
                ...terminalFields.components.items.properties,
                row: { type: 'integer', description: '可省略，默认取 diagrams.rows。' },
              },
            },
          },
          bridges: terminalFields.bridges,
        },
        description: '清楚的单幅图填写。行序、接线和开关初态沿用 diagrams；跨接导线用 bridges 标明上方或下方。多图或更复杂的几何先登记，下一步再画。接点不清时追问。',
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
    .filter((p) => p.kind !== 'junction')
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

type Diagram = { label: string; rows: string[][]; nets: string[][]; openSwitches: string[] }
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function netSignature(groups: string[][]) {
  return groups
    .map((group) => [...group].sort().join(','))
    .sort()
    .join('|')
}

function drawingNets(graph: CircuitGraph) {
  const devicePins = new Set(graph.parts.filter((p) => p.kind !== 'junction').flatMap(terminals))
  const nets = new Map<string, string[]>()
  for (const [pin, node] of wireNodeGroups(graph)) {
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
  constructor(inquiry: boolean) {
    this.inquiry = inquiry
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
        !d.rows.every(
          (row) =>
            Array.isArray(row) &&
            row.length &&
            row.every((id) => typeof id === 'string' && /^[A-Za-z][\w-]{0,35}$/.test(id))
        )
      ) {
        throw new Error('每幅原图需要图号和从上到下、从左到右的元件 ID 行序。')
      }
      const ids = d.rows.flat()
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
      const openSwitches = d.openSwitches === undefined ? [] : d.openSwitches
      if (!Array.isArray(openSwitches) || !openSwitches.every((id) => ids.includes(id))) {
        throw new Error('原图断开的开关必须使用已登记的元件 ID。')
      }
      return { label: d.label.trim(), rows: d.rows, nets: d.nets, openSwitches }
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
      const { label, rows, nets, openSwitches } = this.diagrams[i]
      if (graphs.length > 1 && g.title !== label) {
        throw new Error('第 ' + (i + 1) + ' 图的 title 应为 ' + label)
      }
      if (JSON.stringify(visualRows(g)) !== JSON.stringify(rows)) {
        throw new Error(label + ' 的元件排布与读图记录不符，应为 ' + JSON.stringify(rows))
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
