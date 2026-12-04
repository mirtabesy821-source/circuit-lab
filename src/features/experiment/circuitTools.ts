import type { ClientToolDefinition } from '../../services/api/types.js'
import { LEFT_RAIL, RIGHT_RAIL, VIEW_WIDTH } from './board.js'
import {
  parseExperimentResponse,
  type ApplianceId,
  type ExperimentCommand,
  type MeterPosition,
  type SwitchPosition,
} from './contract.js'
import {
  applyEdits,
  editGraph,
  emptyGraph,
  newPiece,
  pairKey,
  partInsets,
  partNames,
  type CircuitGraph,
  type Edit,
  type InquiryStep,
  type Kind,
  type Piece,
  type Wire,
  type Workspace,
  templateWorkspace,
} from './editorGraph.js'
import { inspectCircuit } from './inspectCircuit.js'
import { sanitizePartParams, type PartParams } from './partParams.js'
import { adjustmentFor } from './teachingParts.js'
import { compactCircuitLayout, layoutTextbookCircuit } from './textbookLayout.js'
import { routeCircuit } from './wireRoute.js'
import { composeTerminals, terminalFields } from './terminalCircuit.js'
import type { PrintedLayout } from './printedLayout.js'
import { completePartialCircuit } from './completePartialCircuit.js'
import { questionCases, verifyQuestion } from './questionChecks.js'
import { visualRows, type UploadedCircuits } from './uploadedCircuits.js'

export const CIRCUIT_CLIENT_TOOLS: ClientToolDefinition[] = [
  {
    name: 'verify_circuit',
    description: '按题设逐项检查当前图的端子连通、开关或滑片状态下的物理读数与伏安法 U/I。返回实际值及 pass/fail/unverified；画布初态保持。',
    input_schema: { type: 'object', properties: { graphIndex: { type: 'integer', minimum: 0 }, cases: questionCases }, required: ['cases'] },
  },
  {
    name: 'open_experiment',
    description:
      '打开课内标准电路模板（仅用于本身为标准排布的课内实验或纯文字设计题；若用户上传的图片本身是跨线、变形或非标准手绘图，禁止套用模板重画，改用 compose_circuit 的 components(带 row) + nets 按原图排布还原）。',
    input_schema: {
      type: 'object',
      properties: {
        circuit: {
          type: 'string',
          enum: [
            'two_lamps_series',
            'two_lamps_parallel',
            'parallel_current_measurement',
            'voltmeter_ammeter_resistance',
            'compare_experiments',
            'open_appliance_circuit',
          ],
          description: '要生成的标准实验类型',
        },
        switchPosition: {
          type: 'string',
          enum: ['main', 'branches', 'main_and_branches'],
          description: 'two_lamps_series 仅支持 main；two_lamps_parallel 支持全部三种',
        },
        meterPosition: {
          type: 'string',
          enum: ['branch1', 'branch2', 'main'],
          description: 'parallel_current_measurement 时电流表位置',
        },
        connection: {
          type: 'string',
          enum: ['external', 'internal'],
          description: 'voltmeter_ammeter_resistance 时电流表外接或内接',
        },
        appliances: {
          type: 'array',
          items: { type: 'string', enum: ['microwave', 'fridge', 'tv', 'fan', 'washer'] },
          description: 'open_appliance_circuit 时选择的 1 到 4 种家用电器',
        },
        title: { type: 'string', description: '可选自定义电路标题' },
      },
      required: ['circuit'],
    },
  },
  {
    name: 'compose_circuit',
    description:
      '【最高优先级】复原用户上传或手绘原图（尤其含跨线、变形、电源在上方或一字排开并联等非标准排布）时，必须使用 components(每件显式填 row: 0, 1, 2... 并按原图从左到右排列) + nets，平台会保留原图排布并自动画出上下跨线与母线，无需手算坐标；branches + trunk 仅限纯文字设计或原图本身就是标准底置干路分层图时使用。支持 mode="append" 或 graphIndex。',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '电路名称，如“测量小灯泡的电功率”' },
        ...terminalFields,
        cases: questionCases,
        mode: {
          type: 'string',
          enum: ['replace', 'append'],
          description: '可选：replace（默认，重置为单图）或 append（追加一张新图到多图对照，最多 6 张）',
        },
        graphIndex: {
          type: 'number',
          description: '可选：当画布已有多个电路图时，指定要替换的电路序号（从 0 开始）',
        },
        branches: {
          type: 'array',
          description:
            '仅用于纯文字设计或原图本身就是“电源在底边、支路自上而下分层”的图；若上传原图排布与标准分层图不同，请改用 components(带 row) + nets。从上到下排列的支路数组',
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                kind: { type: 'string', description: '元件类型，如 lamp, resistor, ammeter, rheostat, switch, diode 等' },
                id: { type: 'string', description: '唯一编号，如 L1, A1, R1, Rp' },
                name: { type: 'string', description: '可选中文名称' },
                closed: { type: 'boolean', description: '开关是否闭合或灯是否装入，默认开关断开、其余闭合' },
                setting: { type: 'number', description: '电阻箱阻值(0-9999)、滑动变阻器百分比(0-100)或传感器档位(0-2)' },
                rheostatMode: {
                  type: 'string',
                  enum: ['left_fixed', 'right_fixed', 'full_wire'],
                  description: '滑动变阻器接法：left_fixed(默认，接 a 与滑片 d)、right_fixed(接滑片 c 与 b) 或 full_wire(接 a 与 b)',
                },
                reversedPolarity: { type: 'boolean', description: '是否故意反接电表或二极管极性以演示故障' },
                params: {
                  type: 'object',
                  description:
                    '可选元件真实参数，如电阻 { resistance: 20 }、灯泡 { resistance: 10, ratedVoltage: 6 }、滑动变阻器 { maxResistance: 50 }、电表 { range: "0.6", internalResistance: 0.5 }',
                },
              },
              required: ['kind', 'id'],
            },
          },
        },
        trunk: {
          type: 'array',
          description:
            '底边干路从左到右串联的元件列表（仅配合 branches 使用，会将电源放到最底行；若原图电源在上方请用 components(row: 0) + nets）',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string' },
              id: { type: 'string' },
              name: { type: 'string' },
              closed: { type: 'boolean' },
              setting: { type: 'number' },
              plusSide: {
                type: 'string',
                enum: ['left', 'right'],
                description: '电源正极朝向，默认 left（左正右负，电流由左母线向上、经支路向右）',
              },
              reversedPolarity: { type: 'boolean' },
              params: {
                type: 'object',
                description: '可选元件参数，如电源 { voltage: 6, internalResistance: 1 } 或熔断器 { maxCurrent: 2 }',
              },
            },
            required: ['kind', 'id'],
          },
        },
        railMeter: {
          type: 'object',
          description: '可选：竖直安装在左或右干路母线上的电流表/灵敏电流计',
          properties: {
            side: { type: 'string', enum: ['left', 'right'] },
            id: { type: 'string' },
            kind: { type: 'string', enum: ['ammeter', 'galvanometer'] },
            reversedPolarity: { type: 'boolean' },
            params: { type: 'object', description: '可选电流表参数，如 { range: "0.6", internalResistance: 0.5 }' },
          },
          required: ['side', 'id'],
        },
        voltmeters: {
          type: 'array',
          description: '可选：并接测电压的电压表列表',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              across: {
                description: '单个元件 id、同支路连续元件 id 数组（如 ["A","R"]），或 "parallel"/"supply"',
              },
              reversedPolarity: { type: 'boolean' },
              params: { type: 'object', description: '可选电压表参数，如 { range: "3", internalResistance: 3000 }' },
            },
            required: ['id', 'across'],
          },
        },
        currentLabels: {
          type: 'array',
          description: '可选：原理图支路或干路上的电流符号标记（如 I1, I2, I）',
          items: {
            type: 'object',
            properties: {
              target: { type: 'string', description: '对应元件 id 或 "main"' },
              label: { type: 'string', description: '如 I1, I2, I' },
            },
            required: ['target', 'label'],
          },
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'compose_circuits',
    description:
      '一次性生成同一道题中的多个电路图（2 至 6 幅，如选择题四个选项 A/B/C/D 或判断题四幅图）。复原非标准/跨线原图选项时优先用 components(带 row) + nets（或 edits + rearrange: false），保留原图排布、故障及初态，在各自 cases 的 states 中设置读数时的开关。',
    input_schema: {
      type: 'object',
      properties: {
        circuits: {
          type: 'array',
          minItems: 2,
          maxItems: 6,
          description: '题目中的全部电路图列表（按题号或 A/B/C/D 顺序排列）',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '电路标题，如“选项 A · 串联电路”' },
              ...terminalFields,
              cases: questionCases,
              branches: { type: 'array', description: '同 compose_circuit.branches' },
              trunk: { type: 'array', description: '同 compose_circuit.trunk' },
              railMeter: { type: 'object', description: '同 compose_circuit.railMeter' },
              voltmeters: { type: 'array', description: '同 compose_circuit.voltmeters' },
              currentLabels: { type: 'array', description: '同 compose_circuit.currentLabels' },
              edits: {
                type: 'array',
                description: '可选：用 edit_circuit 相同的 add/connect 操作搭建特殊拓扑或故障电路',
              },
              rearrange: { type: 'boolean', description: '使用 edits 时是否自动规整布局，默认 true' },
            },
            required: ['title'],
          },
        },
      },
      required: ['circuits'],
    },
  },
  {
    name: 'edit_circuit',
    description:
      '对当前画布（或指定 graphIndex 的电路图）执行精确增删改、移动、翻转/竖放或改线操作。用于按学生要求修改现有电路，搭建特殊拓扑，或配合 rearrange: false 忠实复原用户上传的跨线/变形/手绘原图排布。',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '可选更新电路标题' },
        graphIndex: {
          type: 'number',
          description: '可选：多图工作区中要修改的电路序号（从 0 开始，默认当前选中图）',
        },
        rearrange: {
          type: 'boolean',
          description:
            '是否按教材规则重排位置。空白画布新建时默认 true；复原用户上传的跨线/变形/手绘原图排布时务必传 false 以保留原图坐标与跨线拐角。',
        },
        cases: questionCases,
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: ['add', 'remove', 'connect', 'disconnect', 'move', 'set', 'adjust', 'configure'],
              },
              kind: { type: 'string' },
              id: { type: 'string' },
              name: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
              rotation: { type: 'number' },
              flipped: { type: 'boolean' },
              from: { type: 'string' },
              to: { type: 'string' },
              closed: { type: 'boolean' },
              value: { type: 'number' },
              params: { type: 'object' },
            },
            required: ['op'],
          },
        },
      },
      required: ['edits'],
    },
  },
  {
    name: 'explain_fault',
    description: '聚焦并解释当前画布上存在的故障标注，保留现有接线不变。',
    input_schema: {
      type: 'object',
      properties: {
        fault: { type: 'string', description: '来自当前画布 findings 的 id' },
        reason: { type: 'string', description: '简明故障原因' },
        correction: { type: 'string', description: '基于当前端子的可执行修正方法' },
      },
      required: ['fault', 'reason', 'correction'],
    },
  },
]

const INQUIRY_EXTRA_TOOLS: ClientToolDefinition[] = [
  {
    name: 'review_inquiry_step',
    description: '将学生本轮的自然语言回答点评写回题旁。逐步核对物理含义；只把学生已经答出的连续步骤的原话放入 evidence，答错时传空数组，feedback 给出下一条局部追问。',
    input_schema: { type: 'object', properties: {
      question: { type: 'string', description: '原样填写正在作答的步骤问题' },
      evidence: { type: 'array', items: { type: 'string' }, description: '每个已答对步骤对应一段学生本轮原话' },
      feedback: { type: 'string', description: '给学生的一句话反馈，180 字以内' },
    }, required: ['question', 'evidence', 'feedback'] },
  },
  {
    name: 'set_inquiry_prompt',
    description:
      '围绕学生的原题布置分步解题卡。question 写原题，steps 按解题顺序给出可核对的判断和提示。仅在实验预测题时使用 options 和 targetAction。',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '保留原题所求与已知量，不超过 160 字' },
        steps: {
          type: 'array', minItems: 1, maxItems: 6,
          items: { type: 'object', properties: {
            question: { type: 'string', description: '本轮只问一个判断，优先让学生读图找证据' },
            answer: { type: 'string', description: '此步的正确回答或含单位的数值' },
            options: { type: 'array', items: { type: 'string' }, description: '可选，判断题的 2–4 个选项，包含 answer' },
            alternatives: { type: 'array', items: { type: 'string' }, description: '正确答案的等价表达或等式' },
            retry: { type: 'string', description: '本步答错后，指出应回看哪一处并追问一句' },
            hints: { type: 'array', items: { type: 'string' }, description: '1–3 条由浅入深、紧扣这一步的线索' },
            clueIds: { type: 'array', items: { type: 'string' }, description: '第二次求助时高亮的图上元件或导线键' },
            evidenceIds: { type: 'array', items: { type: 'string' }, description: '仅当本步可用点图回答时填写，可接受的元件 id 或导线键' },
          }, required: ['question', 'answer', 'retry', 'hints'] },
        },
        options: {
          type: 'array',
          items: { type: 'string' },
          minItems: 2,
          maxItems: 4,
          description: '2 到 4 个简短清晰的预测选项',
        },
        targetAction: { type: 'string', description: '预测后建议学生亲手执行的操作，如“点击闭合开关 S”' },
        misconception: { type: 'string', description: '可选：本图针对的迷思概念标签' },
        lockControls: { type: 'boolean', description: '是否锁定开关/灯泡直到预测提交，默认 true' },
        clueIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：高亮提示的元件 id 或导线端点对（如 ["L1", "S1"]）',
        },
        blindTest: { type: 'boolean', description: '是否隐藏电流与故障提示进入盲测，默认 false' },
        hintLevel: { type: 'number', description: '当前提示阶梯 0–3' },
        graphIndex: { type: 'number', description: '可选指定多图序号，默认当前选中图' },
      },
      required: ['question'],
    },
  },
  {
    name: 'highlight_clue',
    description:
      '在探究模式下只高亮 1～2 个相关元件或端子作为观察线索，不直接修改接线也不剧透答案。',
    input_schema: {
      type: 'object',
      properties: {
        clueIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 4,
          description: '需要脉冲高亮提示观察的元件 id（如 ["L1", "A1"]）',
        },
        hintLevel: { type: 'number', description: '当前提示阶梯 1–3' },
        graphIndex: { type: 'number', description: '可选指定多图序号，默认当前选中图' },
      },
      required: ['clueIds'],
    },
  },
]

const REAL_LAB_EXTRA_TOOLS: ClientToolDefinition[] = [
  {
    name: 'register_real_lab_twin',
    description:
      '在还原完实拍实验台的数字孪生电路后，登记识别摘要与存疑/遮挡接线点列表，供学生对照真实桌面核对。',
    input_schema: {
      type: 'object',
      properties: {
        recognizedSummary: {
          type: 'string',
          description: '一句话概述识别出的桌面器材与主要接法（不超过 120 字）',
        },
        uncertainNotes: {
          type: 'array',
          items: { type: 'string' },
          description: '照片中因交叉、遮挡或反光需要学生重点核对的导线或端子说明（可为空数组）',
        },
        graphIndex: { type: 'number', description: '可选指定多图序号，默认 0' },
      },
      required: ['recognizedSummary'],
    },
  },
]

function strictTerminalFields() {
  const baseComponents = terminalFields.components
  const baseProps = baseComponents.items.properties
  return {
    components: {
      ...baseComponents,
      items: {
        ...baseComponents.items,
        required: ['id', 'kind', 'row'],
        properties: {
          ...baseProps,
          row: {
            ...baseProps.row,
            description:
              '必填！该元件在上传图片中的实际视觉行号（最上排为 0，下一排为 1……严禁把图片中同一横排的多个元件拆到不同 row！）',
          },
        },
      },
    },
    nets: {
      ...terminalFields.nets,
      description:
        '按原图真实导线逐点抄录的物理共点端子组（不要把原图拆改重排成标准并联，严禁把所有元件的 .a 都强行归到一组）。用 元件ID.a/b/c/d/e 或角色表示；每个物理端子最多出现一次。',
    },
  }
}

function omitKeys(obj: Record<string, unknown>, keys: readonly string[]) {
  return Object.fromEntries(Object.entries(obj).filter(([key]) => !keys.includes(key)))
}

type CircuitToolOptions = {
  studentText?: string
  inquiryMode?: boolean
  realLabMode?: boolean
  preserveUploadedLayout?: boolean
  upload?: UploadedCircuits
}

export function getCircuitClientTools(options?: CircuitToolOptions): ClientToolDefinition[] {
  const preserve = Boolean(options?.preserveUploadedLayout || options?.upload)
  const baseTools = preserve
    ? CIRCUIT_CLIENT_TOOLS.filter((tool) => tool.name !== 'open_experiment').map((tool) => {
        if (tool.name === 'compose_circuit') {
          const props = omitKeys(tool.input_schema.properties, [
            'branches',
            'trunk',
            'railMeter',
            'voltmeters',
            'currentLabels',
          ])
          return {
            ...tool,
            input_schema: {
              ...tool.input_schema,
              properties: { ...props, ...strictTerminalFields() },
              required: ['title', 'components', 'nets'],
            },
          }
        }
        if (tool.name === 'compose_circuits') {
          const circuitsSchema = tool.input_schema.properties.circuits as {
            items: { properties: Record<string, unknown>; [key: string]: unknown }
            [key: string]: unknown
          }
          const itemProps = omitKeys(circuitsSchema.items.properties, [
            'branches',
            'trunk',
            'railMeter',
            'voltmeters',
            'currentLabels',
          ])
          return {
            ...tool,
            input_schema: {
              ...tool.input_schema,
              properties: {
                ...tool.input_schema.properties,
                circuits: {
                  ...circuitsSchema,
                  items: {
                    ...circuitsSchema.items,
                    properties: {
                      ...itemProps,
                      ...strictTerminalFields(),
                      rearrange: {
                        type: 'boolean',
                        enum: [false],
                        description: '保留原图坐标和走线。',
                      },
                    },
                  },
                },
              },
            },
          }
        }
        if (tool.name === 'edit_circuit') {
          return {
            ...tool,
            input_schema: {
              ...tool.input_schema,
              properties: {
                ...tool.input_schema.properties,
                rearrange: {
                  type: 'boolean',
                  enum: [false],
                  description: '保留原图坐标和走线。',
                },
              },
            },
          }
        }
        return tool
      })
    : [...CIRCUIT_CLIENT_TOOLS]
  const tools = [...baseTools]
  if (options?.inquiryMode) {
    tools.push(...INQUIRY_EXTRA_TOOLS)
  }
  if (options?.realLabMode) {
    tools.push(...REAL_LAB_EXTRA_TOOLS)
  }
  return options?.upload ? options.upload.tools(tools) : tools
}

type ComposeItem = {
  kind: Kind
  id: string
  name?: string
  closed?: boolean
  setting?: number
  rheostatMode?: 'left_fixed' | 'right_fixed' | 'full_wire'
  plusSide?: 'left' | 'right'
  reversedPolarity?: boolean
  params?: PartParams
}

type ComposeRailMeter = {
  side: 'left' | 'right'
  id: string
  kind: 'ammeter' | 'galvanometer'
  reversedPolarity?: boolean
  params?: PartParams
}

type ComposeVoltmeter = {
  id: string
  across: string | string[]
  reversedPolarity?: boolean
  params?: PartParams
}

type ComposeLabel = {
  target: string
  label: string
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const validId = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Za-z][\w-]{0,35}$/.test(id)

function inquirySteps(raw: unknown, graph: CircuitGraph): InquiryStep[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 6) {throw new Error('探究卡需要 1–6 个步骤')}
  const locations = new Set([...graph.parts.map(p => p.id), ...graph.wires.map(([a, b]) => pairKey(a, b))])
  function phrase(v: unknown): string {
    if (typeof v !== 'string' || !v.trim() || v.length > 200) {throw new Error('探究步骤的文字应在 1–200 字内')}
    return v.trim()
  }
  function phrases(v: unknown, min: number, max: number): string[] {
    if (!Array.isArray(v) || v.length < min || v.length > max) {throw new Error(`此步骤字段需要 ${min}–${max} 项`)}
    return v.map(phrase)
  }
  return raw.map(item => {
    if (!isRecord(item)) {throw new Error('探究步骤应包含问题、答案、追问和线索')}
    const step: InquiryStep = { question: phrase(item.question), answer: phrase(item.answer), retry: phrase(item.retry), hints: phrases(item.hints, 1, 3) }
    if (item.options !== undefined) {
      step.options = phrases(item.options, 2, 4)
      if (!step.options.includes(step.answer)) {throw new Error('选项须包含本步正确判断')}
    }
    if (item.alternatives !== undefined) {step.alternatives = phrases(item.alternatives, 0, 12)}
    for (const key of ['clueIds', 'evidenceIds'] as const) {
      if (item[key] === undefined) {continue}
      const ids = phrases(item[key], 0, 12)
      if (ids.some(id => !locations.has(id))) {throw new Error('线索位置必须是本图的元件 id 或导线键')}
      step[key] = ids
    }
    return step
  })
}

const POLAR_KINDS = new Set<Kind>(['ammeter', 'voltmeter', 'diode', 'led'])
const UNSUPPORTED_IN_COMPOSE = new Set<Kind>([
  'junction',
  'transformer',
  'relay',
  'changeover',
  'earth',
])

function parseComposeItem(raw: unknown, allowSupplyProps: boolean): ComposeItem {
  if (!isRecord(raw) || !validId(raw.id) || typeof raw.kind !== 'string') {
    throw new Error('元件项缺少有效的 id 或 kind')
  }
  if (!Object.hasOwn(partNames, raw.kind)) {
    throw new Error('未知元件类型：' + raw.kind)
  }
  const kind = raw.kind as Kind
  if (UNSUPPORTED_IN_COMPOSE.has(kind)) {
    throw new Error(`${kind} 属于特殊多端器件，请改用 edit_circuit 搭建`)
  }
  if (raw.closed !== undefined && typeof raw.closed !== 'boolean') {
    throw new Error(`元件 ${raw.id} 的 closed 必须为布尔值`)
  }
  if (raw.setting !== undefined) {
    const control = adjustmentFor(kind)
    if (!control) {
      throw new Error(`元件 ${raw.id} 不支持 setting 调节`)
    }
    if (
      typeof raw.setting !== 'number' ||
      !Number.isInteger(raw.setting) ||
      raw.setting < 0 ||
      raw.setting > control.max
    ) {
      throw new Error(`元件 ${raw.id} 的 setting 必须为 0 至 ${control.max} 的整数`)
    }
  }
  const rheostatMode = raw.rheostatMode
  if (
    rheostatMode !== undefined &&
    rheostatMode !== 'left_fixed' &&
    rheostatMode !== 'right_fixed' &&
    rheostatMode !== 'full_wire'
  ) {
    throw new Error(`滑动变阻器 ${raw.id} 的 rheostatMode 无效`)
  }
  const plusSide = raw.plusSide
  if (plusSide !== undefined && (!allowSupplyProps || (plusSide !== 'left' && plusSide !== 'right'))) {
    throw new Error(`元件 ${raw.id} 的 plusSide 无效`)
  }
  const params = sanitizePartParams(kind, raw.params)
  return {
    kind,
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined,
    closed: raw.closed,
    setting: raw.setting,
    rheostatMode,
    plusSide,
    reversedPolarity: Boolean(raw.reversedPolarity),
    ...(params ? { params } : {}),
  }
}

export function composeCircuit(raw: unknown, printed?: PrintedLayout): CircuitGraph {
  if (!isRecord(raw) || typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > 60) {
    throw new Error('compose_circuit 需要 1–60 字的 title')
  }
  if (raw.components !== undefined || raw.nets !== undefined) {
    return composeTerminals(raw, raw.title.trim(), printed)
  }
  if (!Array.isArray(raw.branches) || raw.branches.length < 1 || raw.branches.length > 6) {
    throw new Error('compose_circuit 需要 1 至 6 条支路（branches）')
  }
  if (!Array.isArray(raw.trunk) || raw.trunk.length < 1 || raw.trunk.length > 3) {
    throw new Error('compose_circuit 需要 1 至 3 个干路元件（trunk）')
  }
  const branches = raw.branches.map((row) => {
    if (!Array.isArray(row) || row.length < 1 || row.length > 4) {
      throw new Error('每条支路需包含 1 至 4 个元件')
    }
    return row.map((item) => parseComposeItem(item, false))
  })
  const trunk = raw.trunk.map((item) => parseComposeItem(item, true))

  let railMeter: ComposeRailMeter | undefined
  if (raw.railMeter !== undefined) {
    if (
      !isRecord(raw.railMeter) ||
      (raw.railMeter.side !== 'left' && raw.railMeter.side !== 'right') ||
      !validId(raw.railMeter.id)
    ) {
      throw new Error('railMeter 需包含 side (left/right) 和合法 id')
    }
    const meterKind = raw.railMeter.kind ?? 'ammeter'
    if (meterKind !== 'ammeter' && meterKind !== 'galvanometer') {
      throw new Error('railMeter.kind 仅支持 ammeter 或 galvanometer')
    }
    railMeter = {
      side: raw.railMeter.side,
      id: raw.railMeter.id,
      kind: meterKind,
      reversedPolarity: Boolean(raw.railMeter.reversedPolarity),
      ...(sanitizePartParams(meterKind, raw.railMeter.params)
        ? { params: sanitizePartParams(meterKind, raw.railMeter.params) }
        : {}),
    }
  }

  const voltmeters: ComposeVoltmeter[] = []
  if (raw.voltmeters !== undefined) {
    if (!Array.isArray(raw.voltmeters)) {
      throw new Error('voltmeters 必须为数组')
    }
    for (const v of raw.voltmeters) {
      if (!isRecord(v) || !validId(v.id)) {
        throw new Error('电压表项缺少合法 id')
      }
      const vParams = sanitizePartParams('voltmeter', v.params)
      if (typeof v.across === 'string' && v.across.trim()) {
        voltmeters.push({
          id: v.id,
          across: v.across.trim(),
          reversedPolarity: Boolean(v.reversedPolarity),
          ...(vParams ? { params: vParams } : {}),
        })
      } else if (
        Array.isArray(v.across) &&
        v.across.length >= 1 &&
        v.across.every((id) => typeof id === 'string' && id.trim())
      ) {
        voltmeters.push({
          id: v.id,
          across: v.across.map((id) => id.trim()),
          reversedPolarity: Boolean(v.reversedPolarity),
          ...(vParams ? { params: vParams } : {}),
        })
      } else {
        throw new Error(`电压表 ${v.id} 的 across 参数无效`)
      }
    }
  }

  const usedIds = new Set<string>()
  const registerId = (id: string) => {
    if (usedIds.has(id)) {
      throw new Error('元件编号重复：' + id)
    }
    usedIds.add(id)
  }
  for (const item of [...branches.flat(), ...trunk]) {
    registerId(item.id)
  }
  if (railMeter) {
    registerId(railMeter.id)
  }
  for (const v of voltmeters) {
    registerId(v.id)
  }

  const suppliesInBranches = branches.flat().filter((item) => item.kind === 'cell' || item.kind === 'ac')
  const suppliesInTrunk = trunk.filter((item) => item.kind === 'cell' || item.kind === 'ac')
  if (suppliesInBranches.length > 0 || suppliesInTrunk.length !== 1) {
    throw new Error('compose_circuit 必须在 trunk 中包含且仅包含一个电源（cell 或 ac）')
  }
  const supplyItem = suppliesInTrunk[0]
  const plusSide: 'left' | 'right' = supplyItem.plusSide === 'right' ? 'right' : 'left'

  const effectiveBranches: ComposeItem[][] = branches.map((row) => [...row])
  const shuntVoltmeters: {
    id: string
    spanIds: string[]
    rowIdx: number
    reversedPolarity: boolean
    params?: PartParams
  }[] = []

  // Resolve parallel-wide voltmeters as top rows, and span voltmeters anchored on specific rows.
  const pendingShunts: ComposeVoltmeter[] = []
  for (const v of voltmeters) {
    if (v.across === 'parallel' || v.across === 'supply') {
      effectiveBranches.unshift([
        {
          kind: 'voltmeter',
          id: v.id,
          reversedPolarity: v.reversedPolarity,
          ...(v.params ? { params: v.params } : {}),
        },
      ])
    } else {
      pendingShunts.push(v)
    }
  }

  // In a single loop an end device can turn the corner onto the return leg.
  // Keep every measured span together and preserve the terminal order around the loop.
  let returnDevice: ComposeItem | undefined
  const branch = effectiveBranches[0]
  if (effectiveBranches.length === 1 && !railMeter && branch.length > trunk.length + 1) {
    const movable = (item: ComposeItem) =>
      item.kind !== 'rheostat' && !pendingShunts.some(v =>
        typeof v.across === 'string' ? v.across === item.id : v.across.includes(item.id)
      )
    const first = branch[0], last = branch[branch.length - 1]
    if (movable(first)) {
      returnDevice = first
      branch.shift()
      trunk.unshift(returnDevice)
    } else if (movable(last)) {
      returnDevice = last
      branch.pop()
      trunk.push(returnDevice)
    }
  }
  const allRows = [...effectiveBranches, trunk]
  const usedSpans = new Set<string>()
  for (const v of pendingShunts) {
    const targets = Array.isArray(v.across) ? v.across : [v.across]
    const rowIdx = allRows.findIndex((row) => targets.every((id) => row.some((p) => p.id === id)))
    if (rowIdx < 0) {
      throw new Error(`电压表 ${v.id} 跨接的元件不在同一支路中：${targets.join(', ')}`)
    }
    const row = allRows[rowIdx]
    const indices = targets.map((id) => row.findIndex((p) => p.id === id)).sort((a, b) => a - b)
    for (let i = 1; i < indices.length; i++) {
      if (indices[i] !== indices[i - 1] + 1) {
        throw new Error(`电压表 ${v.id} 跨接的元件在支路中必须连续排列`)
      }
    }
    const spanIds = indices.map((idx) => row[idx].id)
    const spanKey = `${rowIdx}:${indices[0]}:${indices[indices.length - 1]}`
    if (usedSpans.has(spanKey)) {
      throw new Error(`同一段元件两端仅支持挂接一只电压表（${spanIds.join('–')}）`)
    }
    usedSpans.add(spanKey)
    shuntVoltmeters.push({
      id: v.id,
      spanIds,
      rowIdx,
      reversedPolarity: Boolean(v.reversedPolarity),
      ...(v.params ? { params: v.params } : {}),
    })
  }

  const shuntedRows = new Set(shuntVoltmeters.map((s) => s.rowIdx))
  const spanHasRheostatByRow = new Set<number>()
  for (const s of shuntVoltmeters) {
    if (s.spanIds.some((id) => allRows[s.rowIdx].some((p) => p.id === id && p.kind === 'rheostat'))) {
      spanHasRheostatByRow.add(s.rowIdx)
    }
  }

  const columns = Math.max(...allRows.map(row => row.length))
  const rowGap = allRows.length === 2 && columns >= 3 ? columns * 54 : 98
  const rowHeights: number[] = []
  for (let r = 0; r < allRows.length; r++) {
    const hasV = shuntedRows.has(r)
    const hasRp = allRows[r].some((p) => p.kind === 'rheostat')
    const vOnRp = spanHasRheostatByRow.has(r)
    if (r === 0) {
      rowHeights.push(85 + (vOnRp ? 68 : hasV ? 40 : hasRp ? 18 : 0))
    } else {
      const baseGap = r === allRows.length - 1 && railMeter ? Math.max(146, rowGap) : rowGap
      const extraGap = vOnRp ? 103 : hasV ? 75 : hasRp ? 30 : 0
      rowHeights.push(rowHeights[r - 1] + baseGap + extraGap)
    }
  }

  const spacing = columns >= 3 ? 126 : 160
  const leftX = railMeter?.side === 'left' ? 48 : LEFT_RAIL
  const railSpan = Math.max(RIGHT_RAIL - leftX, 136 + spacing * (columns - 1))
  const rightX = leftX + railSpan

  const parts: Piece[] = []
  const wires: Wire[] = []
  const placed: Record<string, Piece> = Object.create(null)
  const itemById = new Map<string, ComposeItem>()
  const wireByPartId = new Map<string, Wire>()
  let mainLabelWire: Wire | undefined

  const makeJunction = (id: string, x: number, y: number): string => {
    while (usedIds.has(id)) {
      id += '_'
    }
    usedIds.add(id)
    parts.push(newPiece('junction', id, { x, y }))
    return id + '.a'
  }

  const shuntedPartIds = new Set(shuntVoltmeters.flatMap((s) => s.spanIds))
  let previousRail: { left: string; right: string } | undefined

  allRows.forEach((row, r) => {
    const y = rowHeights[r]
    const isTrunkRow = r === allRows.length - 1
    const curLeft = makeJunction('Jleft' + r, leftX, y)
    const curRight = makeJunction('Jright' + r, rightX, y)

    if (previousRail) {
      const { left: prevLeft, right: prevRight } = previousRail
      if (isTrunkRow && railMeter) {
        const sideX = railMeter.side === 'left' ? leftX : rightX
        const midY = Math.round((rowHeights[r - 1] + y) / 2)
        // rotation=270: unflipped has .a at bottom (+38) and .b at top (-38).
        const defaultFlip =
          railMeter.side === 'left' ? plusSide === 'right' : plusSide === 'left'
        const flipped = railMeter.reversedPolarity ? !defaultFlip : defaultFlip
        const meterPiece: Piece = {
          ...newPiece(railMeter.kind, railMeter.id, { x: sideX, y: midY }),
          rotation: 270,
          ...(flipped ? { flipped: true } : {}),
          ...(railMeter.params ? { params: railMeter.params } : {}),
        }
        parts.push(meterPiece)
        placed[meterPiece.id] = meterPiece
        const topPin = railMeter.id + (flipped ? '.a' : '.b')
        const bottomPin = railMeter.id + (flipped ? '.b' : '.a')
        const prevSide = railMeter.side === 'left' ? prevLeft : prevRight
        const curSide = railMeter.side === 'left' ? curLeft : curRight
        wires.push([prevSide, topPin], [bottomPin, curSide])
        if (railMeter.side === 'left') {
          wires.push([prevRight, curRight])
          mainLabelWire = [prevRight, curRight]
        } else {
          wires.push([prevLeft, curLeft])
          mainLabelWire = [prevLeft, curLeft]
        }
      } else {
        wires.push([prevLeft, curLeft], [prevRight, curRight])
        if (isTrunkRow) {
          mainLabelWire = [prevRight, curRight]
        }
      }
    }

    previousRail = { left: curLeft, right: curRight }
    const slots = isTrunkRow ? row.length : columns
    const firstX = leftX + (railSpan - spacing * (slots - 1)) / 2
    let previous = curLeft

    row.forEach((item, col) => {
      itemById.set(item.id, item)
      const x = Math.round(firstX + spacing * col)
      let flipped = item === returnDevice
      if (item.kind === 'cell' || item.kind === 'ac') {
        flipped = plusSide === 'right'
      } else if (POLAR_KINDS.has(item.kind)) {
        const defaultFlip = isTrunkRow ? plusSide === 'left' : plusSide === 'right'
        flipped = item.reversedPolarity ? !defaultFlip : defaultFlip
      }
      const piece: Piece = {
        ...newPiece(item.kind, item.id, { x, y }),
        ...(item.name ? { name: item.name } : {}),
        closed: item.closed ?? item.kind !== 'switch',
        ...(item.setting !== undefined ? { setting: item.setting } : {}),
        ...(item.params ? { params: item.params } : {}),
        ...(flipped ? { flipped: true } : {}),
      }
      parts.push(piece)
      placed[piece.id] = piece

      if (item.kind === 'rheostat') {
        const mode = item.rheostatMode ?? 'left_fixed'
        if (mode === 'full_wire') {
          const w: Wire = [previous, item.id + '.a']
          wires.push(w)
          wireByPartId.set(item.id, w)
          previous = item.id + '.b'
        } else if (mode === 'left_fixed') {
          let leftTarget = item.id + '.a'
          if (shuntedPartIds.has(item.id)) {
            const jLeft = makeJunction('JshL_' + item.id, x - 54, y)
            wires.push([previous, jLeft])
            leftTarget = item.id + '.a'
            wires.push([jLeft, leftTarget])
          } else {
            wires.push([previous, leftTarget])
          }
          wireByPartId.set(item.id, [previous, leftTarget])
          const isLastInRow = col === row.length - 1
          if (isLastInRow && !shuntedRows.has(r)) {
            const jTopRight = makeJunction('Jrp_' + item.id, rightX, y - 42)
            wires.push([item.id + '.d', jTopRight])
            previous = jTopRight
          } else {
            const jTop = makeJunction('JrpA_' + item.id, x + 54, y - 42)
            const jBot = makeJunction('JrpB_' + item.id, x + 54, y)
            wires.push([item.id + '.d', jTop], [jTop, jBot])
            previous = jBot
          }
        } else {
          const jBot = makeJunction('JrpA_' + item.id, x - 54, y)
          const jTop = makeJunction('JrpB_' + item.id, x - 54, y - 42)
          wires.push([previous, jBot], [jBot, jTop], [jTop, item.id + '.c'])
          wireByPartId.set(item.id, [previous, jBot])
          if (shuntedPartIds.has(item.id)) {
            const jRight = makeJunction('JshR_' + item.id, x + 54, y)
            wires.push([item.id + '.b', jRight])
            previous = jRight
          } else {
            previous = item.id + '.b'
          }
        }
      } else {
        const enterPin = item.id + (flipped ? '.b' : '.a')
        const exitPin = item.id + (flipped ? '.a' : '.b')
        const w: Wire = [previous, enterPin]
        wires.push(w)
        wireByPartId.set(item.id, w)
        previous = exitPin
      }
    })
    const endWire: Wire = [previous, curRight]
    wires.push(endWire)
    const lastItem = row.at(-1)
    if (lastItem && !wireByPartId.has(lastItem.id)) {
      wireByPartId.set(lastItem.id, endWire)
    }
  })

  for (const shunt of shuntVoltmeters) {
    const firstTarget = placed[shunt.spanIds[0]]
    const lastTarget = placed[shunt.spanIds[shunt.spanIds.length - 1]]
    const isTrunkRow = shunt.rowIdx === allRows.length - 1
    const spanHasRheostat = shunt.spanIds.some((id) => placed[id].kind === 'rheostat')
    const yV = firstTarget.y - (spanHasRheostat ? 96 : 68)
    const xV = Math.round((firstTarget.x + lastTarget.x) / 2)
    const defaultFlip = isTrunkRow ? plusSide === 'left' : plusSide === 'right'
    const vFlipped = shunt.reversedPolarity ? !defaultFlip : defaultFlip
    const vPiece: Piece = {
      ...newPiece('voltmeter', shunt.id, { x: xV, y: yV }),
      ...(vFlipped ? { flipped: true } : {}),
      ...(shunt.params ? { params: shunt.params } : {}),
    }
    parts.push(vPiece)
    placed[vPiece.id] = vPiece
    const vLeftPin = shunt.id + (vFlipped ? '.b' : '.a')
    const vRightPin = shunt.id + (vFlipped ? '.a' : '.b')

    const leftMeta = itemById.get(firstTarget.id)
    const rightMeta = itemById.get(lastTarget.id)

    if (firstTarget === lastTarget && firstTarget.kind !== 'rheostat') {
      const targetLeftPin = firstTarget.id + (firstTarget.flipped ? '.b' : '.a')
      const targetRightPin = lastTarget.id + (lastTarget.flipped ? '.a' : '.b')
      wires.push([vLeftPin, targetLeftPin], [vRightPin, targetRightPin])
    } else {
      const leftAnchorX =
        firstTarget.kind === 'rheostat' && (leftMeta?.rheostatMode ?? 'left_fixed') !== 'full_wire'
          ? firstTarget.x - 54
          : firstTarget.x - 38
      const rightAnchorX =
        lastTarget.kind === 'rheostat' && (rightMeta?.rheostatMode ?? 'left_fixed') !== 'full_wire'
          ? lastTarget.x + 54
          : lastTarget.x + 38

      const findLeftTap = () => {
        if (firstTarget.kind === 'rheostat' && (leftMeta?.rheostatMode ?? 'left_fixed') !== 'full_wire') {
          const j = parts.find(
            (p) => p.kind === 'junction' && p.x === leftAnchorX && p.y === firstTarget.y
          )
          if (j) {
            return j.id + '.a'
          }
        }
        return firstTarget.id + (firstTarget.flipped ? '.b' : '.a')
      }
      const findRightTap = () => {
        if (lastTarget.kind === 'rheostat' && (rightMeta?.rheostatMode ?? 'left_fixed') !== 'full_wire') {
          const j = parts.find(
            (p) => p.kind === 'junction' && p.x === rightAnchorX && p.y === lastTarget.y
          )
          if (j) {
            return j.id + '.a'
          }
        }
        return lastTarget.id + (lastTarget.flipped ? '.a' : '.b')
      }
      const leftTap = findLeftTap()
      const rightTap = findRightTap()
      const jVL = makeJunction('JvL_' + shunt.id, leftAnchorX, yV)
      const jVR = makeJunction('JvR_' + shunt.id, rightAnchorX, yV)
      wires.push([vLeftPin, jVL], [jVL, leftTap], [vRightPin, jVR], [jVR, rightTap])
    }
  }

  let currentLabels: Record<string, string> | undefined
  if (Array.isArray(raw.currentLabels) && raw.currentLabels.length > 0) {
    currentLabels = {}
    for (const entry of raw.currentLabels as ComposeLabel[]) {
      if (!isRecord(entry) || typeof entry.target !== 'string' || typeof entry.label !== 'string') {
        continue
      }
      const targetWire =
        entry.target === 'main' ? mainLabelWire : wireByPartId.get(entry.target)
      if (targetWire) {
        currentLabels[pairKey(targetWire[0], targetWire[1])] = entry.label.trim()
      }
    }
    if (Object.keys(currentLabels).length === 0) {
      currentLabels = undefined
    }
  }

  return {
    title: raw.title.trim(),
    parts,
    wires,
    ...(currentLabels ? { currentLabels } : {}),
    checked: false,
  }
}

function buildGraphFromSpec(raw: unknown, printed?: PrintedLayout): CircuitGraph {
  if (isRecord(raw) && (raw.components !== undefined || raw.nets !== undefined)) {
    return composeCircuit(raw, printed)
  }
  if (isRecord(raw) && Array.isArray(raw.edits)) {
    if (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > 60) {
      throw new Error('每个电路需要 1–60 字的 title')
    }
    if (!raw.edits.length || raw.edits.length > 240) {
      throw new Error('edits 必须为 1 至 240 条操作')
    }
    const base = { ...emptyGraph(), title: raw.title.trim() }
    const changed = applyEdits(base, raw.edits as Edit[])
    if (raw.rearrange === false) {
      return { ...changed, changes: undefined }
    }
    const clean = { ...changed, changes: undefined }
    const textbook = layoutTextbookCircuit(clean)
    return textbook !== clean ? textbook : compactCircuitLayout(clean)
  }
  return composeCircuit(raw)
}

function inspectSingleGraphForTool(
  graph: CircuitGraph,
  index?: number,
  cases?: unknown,
  preserveUploadedLayout?: boolean
) {
  const initial = inspectCircuit(graph)
  const closedGraph: CircuitGraph = {
    ...graph,
    parts: graph.parts.map((p) => (p.kind === 'switch' ? { ...p, closed: true } : p)),
  }
  const hasOpenSwitch = graph.parts.some((p) => p.kind === 'switch' && !p.closed)
  const closed = hasOpenSwitch ? inspectCircuit(closedGraph) : initial
  const showDcPolarity = preserveUploadedLayout && !graph.parts.some(p => p.kind === 'ac')
  const maxY = graph.parts.reduce((m, p) => Math.max(m, p.y + 70), 320)
  const maxX = Math.max(
    VIEW_WIDTH,
    ...graph.parts.map((p) => p.x + partInsets(p.kind, p.rotation).right + 20)
  )
  const routed = routeCircuit(graph.parts, graph.wires, maxY, maxX)
  const crossingGaps = routed.routes.filter((r) => r.visible !== r.full).length
  const maxBends = routed.routes.reduce((m, r) => Math.max(m, Math.max(0, r.points.length - 2)), 0)
  const activeFindings = closed.findings.filter(
    (f) =>
      f.id.startsWith('polarity:') ||
      f.id.startsWith('loose:') ||
      f.id.startsWith('short:') ||
      f.id.startsWith('switch-short:') ||
      f.id.startsWith('bypass:') ||
      f.id.startsWith('meter-short:') ||
      f.id.startsWith('meter-series:')
  )
  const verification = cases === undefined ? undefined : verifyQuestion(graph, cases)
  const needsReview = activeFindings.length > 0 || routed.crowded || (verification !== undefined && verification.status !== 'pass')
    const hasAuxiliary = graph.parts.some((p) => p.auxiliary)
    return {
      summary: {
        ...(index !== undefined ? { index } : {}),
        title: graph.title,
        ...(preserveUploadedLayout ? { visualRows: visualRows(graph).map((row, i) => `第${i}行: ${row.join(', ')}`) } : {}),
        ...(hasAuxiliary
          ? {
              autoCompleted: {
                auxiliaryPartIds: graph.parts
                  .filter((p) => p.auxiliary && p.kind !== 'junction')
                  .map((p) => p.id),
                note: '原图无电源，画布已自动用虚线蓝补齐外接演示回路（非原题部分）。请先按原题电路解析，再区分说明补齐部分可供交互体验。',
              },
            }
          : {}),
        ...(verification && { verification }),
      partIds: graph.parts.filter((p) => p.kind !== 'junction').map((p) => p.id),
      wires: graph.wires,
      wireCount: graph.wires.length,
      initialState: {
        openSwitches: graph.parts.filter((p) => p.kind === 'switch' && !p.closed).map((p) => p.id),
        liveParts: [...initial.live],
        meters: Object.fromEntries(initial.meters),
        findings: initial.findings.map((f) => ({ id: f.id, title: f.title, pin: f.pin })),
      },
      whenAllSwitchesClosed: {
        liveParts: [...closed.live],
        meters: Object.fromEntries(closed.meters),
        readings: Object.fromEntries(
          Array.from(closed.metrics, ([id, m]) => {
            const va = closed.pinPotentials.get(id + '.a')
            const vb = closed.pinPotentials.get(id + '.b')
            return [id, {
              ...(m.meterDisplay ? { display: m.meterDisplay } : {}),
              ...(m.voltage !== undefined ? { voltage: Math.round(m.voltage * 1000) / 1000 } : {}),
              ...(m.current !== undefined ? { current: Math.round(m.current * 10000) / 10000 } : {}),
              ...(showDcPolarity && va !== undefined && vb !== undefined && Math.abs(va - vb) > 1e-9
                ? { higherPotentialTerminal: va > vb ? 'a' : 'b' } : {}),
              ...(showDcPolarity && m.signedCurrent !== undefined && Math.abs(m.signedCurrent) > 1e-9
                ? { currentDirection: m.signedCurrent > 0 ? 'a→b' : 'b→a' } : {}),
              ...(m.power !== undefined ? { power: Math.round(m.power * 1000) / 1000 } : {}),
              ...(m.operatingState ? { operatingState: m.operatingState } : {}),
              ...(m.statusNote ? { statusNote: m.statusNote } : {}),
              ...(m.overloaded ? { overloaded: true } : {}),
            }] as const
          }).filter(([, v]) => Object.keys(v).length > 0)
        ),
        findings: closed.findings.map((f) => ({ id: f.id, title: f.title, pin: f.pin })),
      },
      layoutQuality: {
        crowded: routed.crowded,
        crossingGaps,
        maxBends,
      },
    },
    needsReview,
  }
}

export function inspectWorkspaceForTool(
  workspace: Workspace,
  casesByGraph?: Map<number, unknown>,
  preserveUploadedLayout?: boolean
) {
  const rowCheckHint = preserveUploadedLayout
    ? ' 请核对 visualRows 与原图行序。meters/readings 是仿真值，未标参数会使用默认值；解答只采用题面已知量。'
    : ''
  if (workspace.graphs.length === 1) {
    const { summary, needsReview } = inspectSingleGraphForTool(
      workspace.graphs[0],
      undefined,
      casesByGraph?.get(0),
      preserveUploadedLayout
    )
    return {
      ...summary,
      reviewHint: (summary.verification && summary.verification.status !== 'pass'
        ? '按题意验图尚未全部通过，请逐项核对 verification 的期望、实际值或未验证原因。'
        : needsReview
        ? '自检发现接线/极性异常或布线拥堵：若非题设故意演示的故障，请再调用一次工具修正后再输出解答。'
        : '自检通过（电路拓扑与布线正常），请直接向学生输出中文解析正文，不要在正文中再输出 circuit 代码块。') + rowCheckHint,
    }
  }
  const results = workspace.graphs.map((g, i) =>
    inspectSingleGraphForTool(g, i, casesByGraph?.get(i), preserveUploadedLayout)
  )
  const anyCrowded = results.some((r) => r.summary.layoutQuality.crowded)
  return {
    graphCount: workspace.graphs.length,
    activeIndex: workspace.active,
    graphs: results.map((r) => r.summary),
    reviewHint: (results.some(r => r.summary.verification && r.summary.verification.status !== 'pass')
      ? '请逐图核对 verification 中失败或未验证的项目。'
      : anyCrowded
      ? '部分电路图布局较拥挤，可用 edit_circuit 配合 graphIndex 调整元件位置后输出逐图解析。'
      : '多图已全部生成：请核对每幅图是否忠实还原了题设（包括错误选项中的故意故障），确认无误后逐图向学生输出分析正文。') + rowCheckHint,
  }
}

export type ToolExecutionOutcome = {
  workspace: Workspace
  output: string
  isError: boolean
  isExplanationOnly?: boolean
  readOnly?: boolean
  finalText?: string
}

export function executeCircuitTool(
  name: string,
  input: Record<string, unknown>,
  workspace: Workspace,
  options?: CircuitToolOptions
): ToolExecutionOutcome {
  try {
    const upload = options?.upload
    const preserve = Boolean(options?.preserveUploadedLayout || upload)
    if (upload && !upload.allows(name)) {
      throw new Error('请按本轮可用工具先读原图，再按原编号画齐所有电路并逐图判读。')
    }
    if (upload && name === 'read_uploaded_circuits') {
      const observation = upload.read(input)
      const [diagram] = observation.diagrams
      const automatic = observation.diagrams.length === 1 && diagram.components && !diagram.preciseLayout
      const drawing: unknown = automatic
        ? {
            title: diagram.label,
            components: diagram.components,
            bridges: diagram.bridges,
            rowGapRatio: diagram.rowGapRatio,
            ...(diagram.testPoints !== undefined ? { testPoints: diagram.testPoints } : {}),
          }
        : input.drawing
      if (drawing === undefined) {
        return { workspace, output: JSON.stringify(observation), isError: false, readOnly: true }
      }
      if (observation.diagrams.length !== 1 || !isRecord(drawing)) {
        throw new Error('原图已登记。单幅图可随读图提交 drawing，多幅图请用 compose_circuits 一次画齐。')
      }
      if (drawing.edits !== undefined) {
        if (drawing.title === undefined) {
          throw new Error('单幅原图的 drawing 需要电路标题 title。')
        }
        if (drawing.components !== undefined || drawing.nets !== undefined || drawing.bridges !== undefined || drawing.rearrange === true) {
          throw new Error('用 edits 还原原图时请保留坐标，并只提交一套绘图数据。')
        }
        return executeCircuitTool('edit_circuit', { ...drawing, rearrange: false }, workspace, options)
      }
      if (!Array.isArray(drawing.components)) {
        throw new Error('单幅原图的 drawing 需要 components 元件列表。')
      }
      const { rows, nets, openSwitches } = diagram
      const rowById = new Map(rows.flatMap((ids, row) => ids.map(id => [id, row] as const)))
      const components = drawing.components.map(item => {
        if (!isRecord(item) || typeof item.id !== 'string' || !rowById.has(item.id)) {
          throw new Error('drawing 中的每个元件 ID 都应来自本次原图记录。')
        }
        const row = rowById.get(item.id)
        if (item.row !== undefined && item.row !== row) {
          throw new Error(`元件 ${item.id} 的 row 与读图记录不符，应为 ${row}。`)
        }
        return {
          ...item,
          row,
          ...(item.kind === 'switch' && item.closed === undefined ? { closed: !openSwitches.includes(item.id) } : {}),
        }
      })
      const result = executeCircuitTool('compose_circuit', {
        ...drawing, components, nets: drawing.nets === undefined ? nets : drawing.nets,
      }, workspace, options)
      if (automatic && result.isError) {
        // Rendering may fail before the optical check sees a graph. Inspect the submitted
        // observation too, so the next reading can fix the wiring as well as the layout.
        const issues = upload.awaitingDrawing ? upload.photoCheck?.reviewRejectedReading(diagram) : undefined
        upload.discardRejectedReading()
        if (issues?.length) {
          const { error } = JSON.parse(result.output)
          return { ...result, output: JSON.stringify({ error: [error, ...issues].join('；') }) }
        }
      }
      return result
    }
    if (upload && name === 'answer_uploaded_options') {
      return { workspace, output: '已完成逐项判读。', finalText: upload.answer(input), isError: false, readOnly: true }
    }
    if (preserve && input.rearrange === true) {
      throw new Error('复原上传电路请保留原图坐标，rearrange 应为 false。')
    }
    if (name === 'verify_circuit') {
      const index = input.graphIndex === undefined ? workspace.active : input.graphIndex
      if (typeof index !== 'number' || !Number.isInteger(index) || !workspace.graphs[index]) {
        throw new Error('graphIndex 超出当前电路图数量范围')
      }
      const verification = verifyQuestion(workspace.graphs[index], input.cases)
      return { workspace, output: JSON.stringify({ graphIndex: index, verification }), isError: false, readOnly: true }
    }
    if (name === 'open_experiment') {
      if (preserve) {
        return {
          workspace,
          output: JSON.stringify({
            error:
              '本轮包含用户上传的电路图，禁止调用 open_experiment 套用标准模板。请改用 compose_circuit 的 components（每件必填原图视觉行号 row: 0, 1, 2...，同一横排元件填相同 row）+ nets 按原图排布忠实还原。',
          }),
          isError: true,
        }
      }
      let command: ExperimentCommand
      const circuit = input.circuit
      if (circuit === 'compare_experiments') {
        command = parseExperimentResponse({
          action: 'compare_experiments',
          circuits: ['two_lamps_series', 'two_lamps_parallel'],
          switchPosition: 'main',
        }) as ExperimentCommand
      } else if (circuit === 'open_appliance_circuit') {
        command = parseExperimentResponse({
          action: 'open_appliance_circuit',
          appliances: input.appliances as ApplianceId[],
        }) as ExperimentCommand
      } else if (circuit === 'parallel_current_measurement') {
        command = parseExperimentResponse({
          action: 'open_experiment',
          circuit,
          meterPosition: (input.meterPosition ?? 'branch1') as MeterPosition,
        }) as ExperimentCommand
      } else if (circuit === 'voltmeter_ammeter_resistance') {
        command = parseExperimentResponse({
          action: 'open_experiment',
          circuit,
          connection: (input.connection ?? 'external') as 'external' | 'internal',
        }) as ExperimentCommand
      } else {
        command = parseExperimentResponse({
          action: 'open_experiment',
          circuit,
          switchPosition: (input.switchPosition ?? 'main') as SwitchPosition,
        }) as ExperimentCommand
      }
      const next = templateWorkspace(command)
      if (typeof input.title === 'string' && input.title.trim() && input.title.length <= 60) {
        const title = input.title.trim()
        next.graphs = next.graphs.map((g, i) => (i === 0 ? { ...g, title } : g))
      }
      return {
        workspace: next,
        output: JSON.stringify(inspectWorkspaceForTool(next)),
        isError: false,
      }
    }

    if (name === 'compose_circuit') {
      if (preserve) {
        if (input.branches !== undefined || input.trunk !== undefined) {
          return {
            workspace,
            output: JSON.stringify({
              error:
                '本轮包含用户上传的电路图，禁止使用 branches/trunk 等效重画。请改用 components（每件必填原图所在视觉行号 row: 0, 1, 2...）+ nets 按原图排布与物理接线柱忠实还原。',
            }),
            isError: true,
          }
        }
        if (
          !Array.isArray(input.components) ||
          input.components.some((c) => !isRecord(c) || c.row === undefined)
        ) {
          return {
            workspace,
            output: JSON.stringify({
              error:
                '本轮包含用户上传的电路图，components 中每个元件都必须显式填写原图视觉行号 row（0 为最上排，图片中同一横排的元件必须填同一个 row），不可省略。',
            }),
            isError: true,
          }
        }
      }
      const graph = composeCircuit(input, upload?.layoutFor(0))
      const shouldAutoComplete = Boolean(upload?.awaitingDrawing && !upload.isChoice && !options?.realLabMode)
      let next: Workspace
      if (input.mode === 'append') {
        if (workspace.graphs.length >= 6) {
          throw new Error('多图对照最多支持 6 幅电路图')
        }
        next = {
          active: workspace.graphs.length,
          version: workspace.version + 1,
          graphs: [...workspace.graphs, graph],
        }
      } else if (typeof input.graphIndex === 'number') {
        if (
          !Number.isInteger(input.graphIndex) ||
          input.graphIndex < 0 ||
          input.graphIndex >= workspace.graphs.length
        ) {
          throw new Error('graphIndex 超出当前电路图数量范围')
        }
        next = editGraph(workspace, input.graphIndex, graph)
      } else {
        next = {
          active: 0,
          version: workspace.version + 1,
          graphs: [graph],
        }
      }
      if (upload) {
        next = { ...next, graphs: upload.acceptDrawing(next.graphs) }
      }
      if (shouldAutoComplete && next.graphs.length === 1) {
        const completed = completePartialCircuit(next.graphs[0])
        if (completed !== next.graphs[0]) {
          next = { ...next, graphs: [completed] }
        }
      }
      const output = JSON.stringify(inspectWorkspaceForTool(next, new Map([[next.active, input.cases]]), preserve))
      return {
        workspace: next,
        output,
        isError: false,
      }
    }

    if (name === 'compose_circuits') {
      if (!Array.isArray(input.circuits) || input.circuits.length < 2 || input.circuits.length > 6) {
        throw new Error('compose_circuits 需要 2 至 6 幅电路图（circuits）')
      }
      if (preserve) {
        for (const spec of input.circuits) {
          if (isRecord(spec) && spec.rearrange === true) {
            throw new Error('复原上传选项请保留原图坐标，rearrange 应为 false。')
          }
          if (isRecord(spec) && (spec.branches !== undefined || spec.trunk !== undefined)) {
            return {
              workspace,
              output: JSON.stringify({
                error:
                  '本轮包含用户上传的电路图，compose_circuits 中禁止使用 branches/trunk 等效重画。请改用 components（每件必填原图视觉行号 row）+ nets 或 edits 按原图排布还原。',
              }),
              isError: true,
            }
          }
          if (
            isRecord(spec) &&
            spec.components !== undefined &&
            (!Array.isArray(spec.components) ||
              spec.components.some((c) => !isRecord(c) || c.row === undefined))
          ) {
            return {
              workspace,
              output: JSON.stringify({
                error:
                  '本轮包含用户上传的电路图，compose_circuits 中每个 components 元素都必须显式填写原图视觉行号 row。',
              }),
              isError: true,
            }
          }
        }
      }
      const graphs = input.circuits.map((spec, i) =>
        buildGraphFromSpec(
          preserve && isRecord(spec) && Array.isArray(spec.edits) && spec.rearrange === undefined
            ? { ...spec, rearrange: false }
            : spec,
          upload?.layoutFor(i)
        )
      )
      const cases = new Map(input.circuits.map((spec, i) => [i, spec.cases] as const))
      const next: Workspace = {
        active: 0,
        version: workspace.version + 1,
        graphs: upload ? upload.acceptDrawing(graphs) : graphs,
      }
      const output = JSON.stringify(inspectWorkspaceForTool(next, cases, preserve))
      return {
        workspace: next,
        output,
        isError: false,
      }
    }

    if (name === 'edit_circuit') {
      if (!Array.isArray(input.edits) || !input.edits.length || input.edits.length > 240) {
        throw new Error('edits 必须为 1 至 240 条操作')
      }
      const targetIndex =
        typeof input.graphIndex === 'number' ? input.graphIndex : workspace.active
      if (
        !Number.isInteger(targetIndex) ||
        targetIndex < 0 ||
        targetIndex >= workspace.graphs.length
      ) {
        throw new Error('graphIndex 超出当前电路图数量范围')
      }
      const graph = upload?.awaitingDrawing ? emptyGraph() : workspace.graphs[targetIndex]
      if (options?.inquiryMode && !options?.realLabMode && graph.parts.length > 0) {
        return {
          workspace,
          output: JSON.stringify({
            error:
              '当前处于探究模式，禁止直接替学生改线修复电路。请改用 highlight_clue 高亮线索或 set_inquiry_prompt 布置探究引导，让学生亲手在画布修改；若要生成对照反例，请调用 open_experiment 或 compose_circuits。',
          }),
          isError: true,
        }
      }
      const changed = applyEdits(graph, input.edits as Edit[])
      if (input.title !== undefined) {
        if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 60) {
          throw new Error('电路名称无效')
        }
        changed.title = input.title.trim()
      }
      let drawing = changed
      const effectiveRearrange =
        input.rearrange === undefined ? (preserve ? false : undefined) : input.rearrange
      const shouldRearrange =
        (!graph.parts.length && effectiveRearrange !== false) || effectiveRearrange === true
      if (shouldRearrange) {
        const clean = changed.changes ? { ...changed, changes: undefined } : changed
        const textbook = layoutTextbookCircuit(clean)
        if (textbook !== clean) {
          drawing = textbook
        } else if (!graph.parts.length) {
          drawing = compactCircuitLayout(changed)
        }
      } else if (!graph.parts.length && effectiveRearrange === false) {
        drawing = changed.changes ? { ...changed, changes: undefined } : changed
      }
      if (shouldRearrange || (!graph.parts.length && effectiveRearrange === false)) {
        const short = inspectCircuit(drawing).findings.find(
          (f) => f.id.startsWith('switch-short:') || f.id.startsWith('short:')
        )
        if (short) {
          drawing = { ...drawing, checked: true, focus: short.id }
        }
      }
      const shouldAutoComplete = Boolean(upload?.awaitingDrawing && !upload.isChoice && !options?.realLabMode)
      let next = upload?.awaitingDrawing
        ? { active: 0, version: workspace.version + 1, graphs: [drawing] }
        : editGraph(workspace, targetIndex, drawing)
      if (upload) {
        next = { ...next, graphs: upload.acceptDrawing(next.graphs) }
      }
      if (shouldAutoComplete && next.graphs.length === 1) {
        const completed = completePartialCircuit(next.graphs[0])
        if (completed !== next.graphs[0]) {
          next = { ...next, graphs: [completed] }
        }
      }
      const output = JSON.stringify(inspectWorkspaceForTool(next, new Map([[upload?.awaitingDrawing ? 0 : targetIndex, input.cases]]), preserve))
      return {
        workspace: next,
        output,
        isError: false,
      }
    }

    if (name === 'explain_fault') {
      const graph = workspace.graphs[workspace.active]
      const currentFindings = inspectCircuit(graph).findings
      const finding = currentFindings.find((f) => f.id === input.fault)
      if (
        !finding ||
        typeof input.reason !== 'string' ||
        !input.reason.trim() ||
        typeof input.correction !== 'string' ||
        !input.correction.trim() ||
        input.reason.length > 600 ||
        input.correction.length > 600
      ) {
        return {
          workspace,
          output: JSON.stringify({
            error: '未找到对应的故障编号或解释内容过长',
            availableFindings: currentFindings.map((f) => ({ id: f.id, title: f.title, pin: f.pin })),
          }),
          isError: true,
        }
      }
      const next = editGraph(workspace, workspace.active, {
        ...graph,
        checked: true,
        focus: finding.id,
        explanation: { fault: finding.id, reason: input.reason, correction: input.correction },
      })
      return {
        workspace: next,
        output: JSON.stringify({ ok: true, focusedFault: finding.id }),
        isError: false,
        isExplanationOnly: true,
      }
    }

    if (name === 'review_inquiry_step') {
      const graph = workspace.graphs[workspace.active]
      const prompt = graph.inquiry
      const answers = prompt?.answers ?? []
      const pending = prompt?.steps?.slice(answers.length)
      if (!options?.inquiryMode || !options.studentText || !prompt || !pending?.length || input.question !== pending[0].question) {
        throw new Error('请核对学生当前作答的步骤')
      }
      const quotes = input.evidence
      const studentText = options.studentText
      if (!Array.isArray(quotes) || quotes.length > pending.length ||
        quotes.some(q => typeof q !== 'string' || !q.trim() || !studentText.includes(q)) ||
        typeof input.feedback !== 'string' || !input.feedback.trim() || input.feedback.length > 180) {
        throw new Error('请为每个已答对步骤逐字引用学生本轮回答，并给出一句点评')
      }
      const inquiry = { ...prompt, coachNote: input.feedback.trim(), answers: [...answers, ...quotes],
        ...(quotes.length ? { hintLevel: 0, clueIds: [], explained: !prompt.thenPredict && quotes.length === pending.length } : {}) }
      return { workspace: editGraph(workspace, workspace.active, { ...graph, inquiry }), output: '点评已显示在题旁。',
        isError: false, isExplanationOnly: true }
    }
    if (name === 'set_inquiry_prompt') {
      const targetIndex =
        typeof input.graphIndex === 'number' ? input.graphIndex : workspace.active
      if (
        !Number.isInteger(targetIndex) ||
        targetIndex < 0 ||
        targetIndex >= workspace.graphs.length
      ) {
        throw new Error('graphIndex 超出当前电路图数量范围')
      }
      if (typeof input.question !== 'string' || !input.question.trim() || input.question.length > 160) {
        throw new Error('set_inquiry_prompt 需要 1–160 字的 question')
      }
      const graph = workspace.graphs[targetIndex]
      const steps = input.steps === undefined ? undefined : inquirySteps(input.steps, graph)
      const options = steps ? [] : input.options
      if (!Array.isArray(options) || (!steps && options.length < 2) ||
        options.length > 4 || options.some(o => typeof o !== 'string' || !o.trim())) {
        throw new Error('set_inquiry_prompt 需要 2 至 4 个有效 options')
      }
      const clueIds = Array.isArray(input.clueIds)
        ? input.clueIds.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        : undefined
      const hintLevel =
        typeof input.hintLevel === 'number' && Number.isInteger(input.hintLevel)
          ? Math.max(0, Math.min(3, input.hintLevel))
          : undefined
      const next = editGraph(workspace, targetIndex, {
        ...graph,
        inquiry: {
          question: input.question.trim(),
          options: options.map((o) => o.trim()),
          ...(steps ? { steps } : {}),
          ...(typeof input.targetAction === 'string' && input.targetAction.trim()
            ? { targetAction: input.targetAction.trim() }
            : {}),
          ...(typeof input.misconception === 'string' && input.misconception.trim()
            ? { misconception: input.misconception.trim() }
            : {}),
          lockControls: !steps && input.lockControls !== false,
          ...(clueIds?.length ? { clueIds } : {}),
          ...(typeof input.blindTest === 'boolean' ? { blindTest: input.blindTest } : {}),
          ...(hintLevel !== undefined ? { hintLevel } : {}),
        },
      })
      return {
        workspace: next,
        output: JSON.stringify({
          ok: true,
          question: input.question.trim(),
          options: options.length,
          steps: steps?.length,
          lockControls: !steps && input.lockControls !== false,
        }),
        isError: false,
        isExplanationOnly: true,
      }
    }

    if (name === 'highlight_clue') {
      const targetIndex =
        typeof input.graphIndex === 'number' ? input.graphIndex : workspace.active
      if (
        !Number.isInteger(targetIndex) ||
        targetIndex < 0 ||
        targetIndex >= workspace.graphs.length
      ) {
        throw new Error('graphIndex 超出当前电路图数量范围')
      }
      if (!Array.isArray(input.clueIds) || input.clueIds.length === 0) {
        throw new Error('highlight_clue 需要至少 1 个 clueIds')
      }
      const clueIds = input.clueIds.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      if (!clueIds.length) {
        throw new Error('clueIds 不能为空')
      }
      const graph = workspace.graphs[targetIndex]
      const hintLevel =
        typeof input.hintLevel === 'number' && Number.isInteger(input.hintLevel)
          ? Math.max(1, Math.min(3, input.hintLevel))
          : Math.min(3, (graph.inquiry?.hintLevel ?? 0) + 1)
      const baseInquiry = graph.inquiry ?? {
        question: '结合高亮线索观察当前电路，你认为问题或规律出在哪里？',
        options: ['某处断路或未接通', '存在短路或局部短接', '正常通路'],
        lockControls: false,
      }
      const next = editGraph(workspace, targetIndex, {
        ...graph,
        inquiry: {
          ...baseInquiry,
          clueIds,
          hintLevel,
        },
      })
      return {
        workspace: next,
        output: JSON.stringify({ ok: true, clueIds, hintLevel }),
        isError: false,
        isExplanationOnly: true,
      }
    }

    if (name === 'register_real_lab_twin') {
      const targetIndex =
        typeof input.graphIndex === 'number' ? input.graphIndex : workspace.active
      if (
        !Number.isInteger(targetIndex) ||
        targetIndex < 0 ||
        targetIndex >= workspace.graphs.length
      ) {
        throw new Error('graphIndex 超出当前电路图数量范围')
      }
      if (typeof input.recognizedSummary !== 'string' || !input.recognizedSummary.trim()) {
        throw new Error('register_real_lab_twin 需要 recognizedSummary')
      }
      const uncertainNotes = Array.isArray(input.uncertainNotes)
        ? input.uncertainNotes
            .filter((n): n is string => typeof n === 'string' && n.trim().length > 0)
            .map((n) => n.trim())
        : []
      const graph = workspace.graphs[targetIndex]
      const prevTwin = graph.realLab ?? {
        photoFileId: '',
        photoName: 'real-lab.jpg',
        symptom: 'check_only' as const,
        stage: 'verify' as const,
      }
      const next = editGraph(workspace, targetIndex, {
        ...graph,
        realLab: {
          ...prevTwin,
          recognizedSummary: input.recognizedSummary.trim(),
          uncertainNotes,
        },
      })
      return {
        workspace: next,
        output: JSON.stringify({
          ok: true,
          recognizedSummary: input.recognizedSummary.trim(),
          uncertainCount: uncertainNotes.length,
        }),
        isError: false,
      }
    }

    return {
      workspace,
      output: JSON.stringify({ error: '未知工具名称：' + name }),
      isError: true,
    }
  } catch (error) {
    return {
      workspace,
      output: JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }),
      isError: true,
    }
  }
}
