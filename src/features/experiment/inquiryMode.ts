import {
  pairKey,
  type CircuitGraph,
  type InquiryPrediction,
  type InquiryPrompt,
  type Wire,
} from './editorGraph.js'
import { inspectCircuit } from './inspectCircuit.js'
import { formatCurrent, formatVoltage } from './partParams.js'
import type { SchoolStage } from '../../services/settings.js'

export { formatPinFriendly } from './pinLabels.js'

export const MISCONCEPTION_PATTERNS = [
  {
    id: 'simultaneous_series',
    belief: '两灯同时亮灭，一定是串联',
    counterExperiment:
      '用 open_experiment(circuit="compare_experiments") 展示两灯串联与干路开关控制的两灯并联，引导学生预测后再分别取下一盏灯验证。',
  },
  {
    id: 'current_consumed',
    belief: '电流经过第一个用电器后会变小（被消耗）',
    counterExperiment:
      '用 compose_circuit 生成两灯串联并在正极侧、两灯之间、负极侧分别串入电流表 A1、A2、A3，让学生预测三表读数后合闸对比。',
  },
  {
    id: 'closer_to_positive_brighter',
    belief: '串联电路中靠近电源正极的灯泡更亮',
    counterExperiment:
      '用 compose_circuits 生成两幅阻值不同（如 5Ω 与 20Ω）的两灯串联电路（互换 L1 与 L2 位置），引导学生比较对调前后的亮暗是否由位置决定。',
  },
  {
    id: 'switch_position_series',
    belief: '串联电路中开关必须接在正极和灯泡之间才起作用',
    counterExperiment:
      '用 compose_circuits 生成开关分别在正极侧、两灯之间、负极侧的三幅串联图，让学生预测各开关断开后的灯态并开合验证。',
  },
  {
    id: 'more_branches_larger_resistance',
    belief: '并联支路越多，总电阻越大（干路电流越小）',
    counterExperiment:
      '用 compose_circuit 生成干路带电流表、带支路开关的二/三支路并联电路，引导学生逐一闭合支路开关并观察干路电流表示数变化。',
  },
] as const

export function buildDefaultInquiryPrompt(
  graph: CircuitGraph,
  inspection: ReturnType<typeof inspectCircuit>,
  stage: SchoolStage = 'middle'
): InquiryPrompt | undefined {
  if (graph.parts.filter((p) => p.kind !== 'junction').length < 2) {
    return undefined
  }
  const openSwitches = graph.parts.filter((p) => p.kind === 'switch' && !p.closed)
  const closedLamps = graph.parts.filter((p) => p.kind === 'lamp' && p.closed)
  const lamps = graph.parts.filter((p) => p.kind === 'lamp')

  if (openSwitches.length > 0 && lamps.length >= 2) {
    const sw = openSwitches[0]
    return {
      question: {
        primary: `合上开关 ${sw.id}，哪几盏灯会亮？`,
        middle: `如果闭合开关 ${sw.id}，你预测电路中的灯泡和通路会出现什么现象？`,
        high: `闭合开关 ${sw.id} 后，哪些灯有电流通过？结合两端电压预测亮灭。`,
      }[stage],
      options: ['全部正常发光', '都亮，但有灯偏暗或过亮', '只有部分发光', '全部不亮', '出现短路或异常'],
      targetAction: `点击闭合开关 ${sw.id}`,
      lockControls: true,
    }
  }

  if (openSwitches.length > 0) {
    const sw = openSwitches[0]
    return {
      question: {
        primary: `合上开关 ${sw.id} 后，图中的用电器会正常工作吗？`,
        middle: `准备闭合开关 ${sw.id} 前，先预测一下接通后的电路状态：`,
        high: `闭合开关 ${sw.id} 后，沿图中的电流路径判断电源与负载的工作状态。`,
      }[stage],
      options: ['正常通电工作', '断路无电流', '电源短路或电表异常'],
      targetAction: `点击闭合开关 ${sw.id}`,
      lockControls: true,
    }
  }

  if (closedLamps.length >= 2 && inspection.live.size > 0) {
    const target = closedLamps[0]
    return {
      question: {
        primary: `取下灯泡 ${target.id}，另一盏灯还会亮吗？`,
        middle: `保持现有开关闭合，如果点击取下灯泡 ${target.id}，另一盏灯会怎样？`,
        high: `取下灯泡 ${target.id} 后，另一盏灯的电流和亮度如何变化？给出判断依据。`,
      }[stage],
      options: ['另一盏继续亮（互不影响）', '两盏一起熄灭（串联断路）', '亮度明显改变'],
      targetAction: `点击取下灯泡 ${target.id}`,
      lockControls: true,
    }
  }

  return {
    question: {
      primary: '顺着导线看一圈，图中的用电器能工作吗？',
      middle: '在当前接线状态下，你预测电路是否能正常形成工作通路？',
      high: '按当前接线分析各支路的电流路径，预测电路能否正常工作。',
    }[stage],
    options: ['正常形成工作通路', '存在断路受阻', '存在短路或反接故障'],
    targetAction: '点击开关或“检查接线”验证',
    lockControls: true,
  }
}

function isLampLit(inspection: ReturnType<typeof inspectCircuit>, id: string) {
  const state = inspection.metrics.get(id)?.operatingState
  return state === 'dim' || state === 'normal' || state === 'bright'
}

export function capturePredictionSnapshot(graph: CircuitGraph): Omit<InquiryPrediction, 'choice' | 'reason' | 'submittedAt'> {
  const inspection = inspectCircuit(graph)
  const beforeLitLamps = graph.parts
    .filter((p) => p.kind === 'lamp' && p.closed && isLampLit(inspection, p.id))
    .map((p) => p.id)
  const beforeClosed: Record<string, boolean> = {}
  for (const p of graph.parts) {
    if (['switch', 'lamp', 'changeover', 'fuse'].includes(p.kind)) {
      beforeClosed[p.id] = p.closed
    }
  }
  return { beforeLitLamps, beforeClosed, beforeWires: graph.wires.map(([a, b]) => pairKey(a, b)).sort() }
}

export type ObservationEvaluation = {
  status: 'waiting' | 'match' | 'conflict' | 'observe'
  headline: string
  detail: string
}

const CRITICAL_FINDING_PREFIXES = ['short:', 'switch-short:', 'meter-short:', 'polarity:', 'bypass:', 'meter-series:']

export function evaluatePredictionObservation(
  graph: CircuitGraph,
  inspection: ReturnType<typeof inspectCircuit>,
  prompt: InquiryPrompt
): ObservationEvaluation {
  const prediction = prompt.prediction
  if (!prediction) {
    return {
      status: 'waiting',
      headline: '等待提交预测',
      detail: '选择预测结论后，即可解锁开关与元件操作进行实测验证。',
    }
  }

  const namedParts = graph.parts.filter(p => Object.hasOwn(prediction.beforeClosed, p.id) &&
    prompt.targetAction?.match(/[A-Za-z][\w-]*/g)?.includes(p.id))
  const action = prompt.targetAction ?? ''
  const checkRequested = action.includes('检查接线')
  const changedControls =
    graph.parts.some(
      (p) =>
        Object.hasOwn(prediction.beforeClosed, p.id) &&
        prediction.beforeClosed[p.id] !== p.closed
    )
  const currentWires = graph.wires.map(([a, b]) => pairKey(a, b)).sort()
  const beforeWires = prediction.beforeWires
  const wiresChanged = beforeWires && (currentWires.length !== beforeWires.length ||
    currentWires.some((wire, i) => wire !== beforeWires[i]))
  const targetReached = namedParts.length > 0
    ? namedParts.every(p => prediction.beforeClosed[p.id] !== p.closed)
    : checkRequested
      ? prompt.checkedAfterPrediction || (action.includes('开关') && graph.parts.some(p =>
          p.kind === 'switch' && Object.hasOwn(prediction.beforeClosed, p.id) && prediction.beforeClosed[p.id] !== p.closed))
      : changedControls || wiresChanged

  if (action && !targetReached) {
    return {
      status: 'waiting',
      headline: '预测已锁定，请动手操作电路验证！',
      detail: prompt.targetAction
        ? `下一步：${prompt.targetAction}，观察亮灭与电流变化。`
        : '请合上开关或取下灯泡，观察画布上的实际现象。',
    }
  }

  const lamps = graph.parts.filter((p) => p.kind === 'lamp')
  const installedLamps = lamps.filter((p) => p.closed)
  const litLamps = installedLamps.filter((p) => isLampLit(inspection, p.id))
  const allLit = installedLamps.length > 0 && litLamps.length === installedLamps.length
  const allNormal = allLit && litLamps.every((p) => inspection.metrics.get(p.id)?.operatingState === 'normal')
  const hasCriticalFault = inspection.findings.some((f) =>
    CRITICAL_FINDING_PREFIXES.some((prefix) => f.id.startsWith(prefix))
  )
  const hasOpenFault = inspection.findings.some(
    (f) => f.id.startsWith('loose:') || f.id.startsWith('open:') || f.id.startsWith('supply-count')
  )

  let actualSummary = ''
  if (lamps.length > 0) {
    if (hasCriticalFault && litLamps.length === 0) {
      actualSummary = '电路存在短路、短接或仪表异常，灯泡未正常发光'
    } else if (allLit) {
      actualSummary =
        installedLamps.length < lamps.length
          ? `已取下部分灯泡，其余灯泡（${litLamps.map((l) => l.id).join('、')}）继续亮`
          : `全部已装入灯泡（${litLamps.map((l) => l.id).join('、')}）发光`
    } else if (litLamps.length > 0) {
      actualSummary = `仅 ${litLamps.map((l) => l.id).join('、')} 发光，其余未亮`
    } else {
      actualSummary = '所有灯泡均不亮'
    }
    const example = installedLamps.find((p) => inspection.metrics.get(p.id)?.statusNote) ?? litLamps[0]
    if (example) {
      const metric = inspection.metrics.get(example.id)
      if (metric?.current !== undefined && metric.voltage !== undefined) {
        const state = metric.operatingState
        const effect = state === 'undervoltage' ? '欠压，虽有电流通过却无法点亮'
          : state === 'dim' ? '发光偏暗' : state === 'bright' ? '过亮' : state === 'burned' ? '已烧毁' : '正常发光'
        actualSummary += `。${example.id} 两端电压为 ${formatVoltage(metric.voltage)}，电流为 ${formatCurrent(metric.current)}，${effect}`
      }
    }
  } else if (hasCriticalFault) {
    actualSummary = '电路存在短路或电表异常'
  } else if (inspection.live.size > 0 && !hasOpenFault) {
    actualSummary = '电路形成闭合工作通路'
  } else {
    actualSummary = '当前为断路或未通电状态'
  }

  const choice = prediction.choice
  let matched: boolean | undefined
  if (choice.includes('全部正常发光')) {
    matched = !hasCriticalFault && allNormal
  } else if (choice === '都亮，但有灯偏暗或过亮') {
    matched = !hasCriticalFault && allLit && !allNormal
  } else if (choice.includes('正常通电工作') || choice.includes('正常形成工作通路')) {
    matched = !hasCriticalFault && (lamps.length > 0 ? allLit : inspection.live.size > 0)
  } else if (choice.includes('继续亮')) {
    matched = installedLamps.length < lamps.length && litLamps.length > 0
  } else if (choice.includes('一起熄灭') || choice.includes('全部不亮')) {
    matched = litLamps.length === 0
  } else if (choice.includes('只有部分发光')) {
    matched = litLamps.length > 0 && litLamps.length < installedLamps.length
  } else if (choice.includes('短路') || choice.includes('异常') || choice.includes('反接')) {
    matched = hasCriticalFault
  } else if (choice.includes('断路')) {
    matched = !hasCriticalFault && (hasOpenFault || inspection.live.size === 0)
  }

  if (matched === true) {
    return {
      status: 'match',
      headline: '预测吻合！现在试着用闭合通路解释原因',
      detail: `实测现象：${actualSummary}。点击一条导线或在右侧对话区说出你的判断依据。`,
    }
  }
  if (matched === false) {
    return {
      status: 'conflict',
      headline: `发现认知冲突！你预测「${choice}」`,
      detail: `但实测发现：${actualSummary}。观察电流箭头与阻断位置，想想为什么会和直觉不一样？`,
    }
  }
  return {
    status: 'observe',
    headline: '观察已记录',
    detail: `你预测「${choice}」，当前实测：${actualSummary}。请继续用闭合通路解释这一现象。`,
  }
}

export function buildHintDraftText(graph: CircuitGraph, nextLevel: number): string {
  const title = graph.title || '当前电路'
  if (nextLevel <= 1) {
    return `【探究阶梯提示 · 第 1 阶（观察线索）】我在看《${title}》，请不要直接告诉我答案或修改电路，先提示我应该重点观察图中的哪条电流路径或哪处现象？`
  }
  if (nextLevel === 2) {
    return `【探究阶梯提示 · 第 2 阶（局部聚焦）】我还是不太确定《${title}》的问题所在，请高亮 1～2 个关键元件或端子，并给我一个启发性的小问题。`
  }
  return `【探究阶梯提示 · 第 3 阶（方案共创）】我已经观察过线索了，请提示我《${title}》的修改方向（让我自己动手在画布上删改导线，不要替我修改）。`
}

export function buildInquirySystemAddendum(graph: CircuitGraph): string {
  const misconceptionRules = MISCONCEPTION_PATTERNS.map(
    (m, i) => `${i + 1}. 若学生表达「${m.belief}」：不要只用文字说教反驳，先通过 ${m.counterExperiment}`
  ).join('\n')

  const inquiryState = graph.inquiry
    ? `当前画布探究状态：题目「${graph.inquiry.question}」，学生预测「${graph.inquiry.prediction?.choice ?? '尚未提交'}」${graph.inquiry.prediction?.reason ? `（理由：${graph.inquiry.prediction.reason}）` : ''}，当前提示阶梯=${graph.inquiry.hintLevel ?? 0}，盲测=${Boolean(graph.inquiry.blindTest)}。`
    : '当前画布尚未附加探究预测题。'

  return [
    '',
    '## 【课堂探究模式（苏格拉底防剧透）已开启】',
    '围绕原题所求，每轮只问一个学生可以回答或指给你看的小问题。学生答完再追问，若已独立给出完整正确推理即可结束。已有分步卡时延续当前步骤。',
    '1. **禁止直接剧透和代改电路**：不要在首句直接甩出完整答案，也不要调用 edit_circuit 直接替学生修好现有画布上的故障（工具层面也已拦截对非空画布的修复型 edit_circuit）。',
    '已有分步卡时，学生发来【探究作答】或在对话里回答当前问题，用 review_inquiry_step 将点评写回原卡。按物理含义接受等价的自然语言或不同解法。引用学生原话，已论证和算对整题时一次确认所有相应步骤。不要重新出题。',
    '2. 画好题图就调用 set_inquiry_prompt。识图、故障、计算题传 question（含原题条件和所求）与 steps（读图判断、关系、原题答案）。以题干为准，缺数据就用符号。电表题先辨测量对象，开关题先追路径，故障题先定位观察证据。每步给可接受表述、错答追问、逐级线索。只有确需动手预测验证的题才传 options 和明确元件编号的 targetAction。卡片已经显示问题，聊天中不要展示后续答案。',
    '3. **三阶苏格拉底分级提示**：',
    '   - 第 1 阶（观察导向）：学生问“为什么不亮/哪里错了”时，不直接说出故障名称，而是引导他看画布上的橙色断路虚线、红色短路线或开关位置停在哪里；',
    '   - 第 2 阶（局部聚焦）：学生再次求助时，调用 highlight_clue 高亮 1～2 个关键元件 id 或导线（如 ["L1", "S1"]），并抛出一个二选一思考题；',
    '   - 第 3 阶（共创改法）：学生仍卡壳时，指明调整方向（如“需要断开跨过 L1 的旁路导线”），请学生自己在画布选中导线删除并复测。',
    '4. **点评学生解释**：当学生提交自己的通路解释或提出认知冲突困惑时，先肯定其合理观察，再针对偏差处用闭合回路追踪法追问一句，确认理解后再总结。',
    '5. **迷思概念反例引擎**：',
    misconceptionRules,
    inquiryState,
    graph.inquiry?.steps ? `已完成判断：${JSON.stringify(graph.inquiry.answers ?? [])}；当前步骤：${graph.inquiry.steps[graph.inquiry.answers?.length ?? 0]?.question ?? '步骤已完成'}` : '',
  ].join('\n')
}

export function sameWireSet(a: Wire[], b: Wire[]): boolean {
  const setA = new Set(a.map(([u, v]) => pairKey(u, v)))
  const setB = new Set(b.map(([u, v]) => pairKey(u, v)))
  if (setA.size !== setB.size) {
    return false
  }
  for (const key of setA) {
    if (!setB.has(key)) {
      return false
    }
  }
  return true
}
