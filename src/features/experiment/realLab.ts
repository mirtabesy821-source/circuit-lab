import { pairKey, partNames, type CircuitGraph, type Piece, type RealLabSymptom, type Wire } from './editorGraph.js'
import { formatPinFriendly } from './inquiryMode.js'
import { inspectCircuit } from './inspectCircuit.js'

export type SymptomOption = {
  id: RealLabSymptom
  label: string
  short: string
}

export const SYMPTOM_OPTIONS: readonly SymptomOption[] = [
  { id: 'all_off', label: '闭合开关后，灯全不亮', short: '灯全不亮' },
  { id: 'one_lit', label: '只有一盏灯亮，另一盏不亮', short: '只有一盏亮' },
  { id: 'dim', label: '灯泡发微光（比平时暗很多）', short: '灯光很暗' },
  { id: 'meter_reverse', label: '电表指针反向偏转', short: '电表反偏' },
  { id: 'meter_zero', label: '闭合后电表几乎无示数', short: '电表无示数' },
  { id: 'check_only', label: '不确定现象，请帮我核对接线', short: '整体排障' },
]

export type HardwareCheckItem = {
  id: string
  title: string
  detail: string
}

export const HARDWARE_CHECKLIST_ITEMS: readonly HardwareCheckItem[] = [
  {
    id: 'contact',
    title: '1. 紧固接触点（最高频）',
    detail: '检查小灯泡是否旋紧在灯座里，压紧开关、电池盒和所有接线柱螺母，避免金属片虚接。',
  },
  {
    id: 'battery',
    title: '2. 排查电源与电池装向',
    detail: '确认多节干电池没有装反，必要时换新电池或用电压表直接测电池盒两端是否有电压。',
  },
  {
    id: 'bulb',
    title: '3. 交叉替换排查灯丝断路',
    detail: '把不亮的小灯泡拧下来换到已知完好的灯座上试一试，排除灯丝烧断或灯座损坏。',
  },
  {
    id: 'wire',
    title: '4. 并联试触排查导线内部断芯',
    detail: '用一根确认完好的备用导线，依次跨接在怀疑断线的导线两端，看灯泡是否突然点亮。',
  },
]

export const METER_CHECKLIST_ITEMS: readonly HardwareCheckItem[] = [
  {
    id: 'meter_contact',
    title: '1. 检查电表接线柱与导线夹',
    detail: '确认红/黑表笔或鳄鱼夹没有夹到导线绝缘皮上，拧紧 0.6A/3A 或 3V/15V 接线柱。',
  },
  {
    id: 'meter_range',
    title: '2. 核对量程与指针零位',
    detail: '若大量程偏转极小，可先试触并改用小量程；断开开关检查指针是否完成机械调零。',
  },
  {
    id: 'meter_series_open',
    title: '3. 排查干路隐性断路或电池没电',
    detail: '即使接法正确，电池电量耗尽或开关触点氧化也会导致电表无示数。',
  },
]

export type VirtualRealConflictResult = {
  hasConflict: boolean
  kind?: 'virtual_lit_real_off' | 'virtual_ok_meter_issue'
  title: string
  summary: string
  checklist: readonly HardwareCheckItem[]
}

const CRITICAL_FAULT_PREFIXES = [
  'short:',
  'switch-short:',
  'meter-short:',
  'meter-series:',
  'loose:',
  'bypass:',
  'supply-count',
  'wiper:',
]

export function detectVirtualRealConflict(
  graph: CircuitGraph,
  inspection: ReturnType<typeof inspectCircuit>,
  symptom: RealLabSymptom
): VirtualRealConflictResult {
  // 真实实验排障假设桌面开关最终会被闭合来观察现象，因此将未闭合开关按闭合态复核拓扑
  const hasOpenSwitch = graph.parts.some((p) => p.kind === 'switch' && !p.closed)
  const evalGraph = hasOpenSwitch
    ? { ...graph, parts: graph.parts.map((p) => (p.kind === 'switch' ? { ...p, closed: true } : p)) }
    : graph
  const evalResult = hasOpenSwitch ? inspectCircuit(evalGraph) : inspection

  const criticalFault = evalResult.findings.find((f) =>
    CRITICAL_FAULT_PREFIXES.some((prefix) => f.id.startsWith(prefix))
  )
  const polarityFault = evalResult.findings.find((f) => f.id.startsWith('polarity:'))

  const litLamps = evalGraph.parts.filter((p) => {
    if (p.kind !== 'lamp' || !p.closed) {
      return false
    }
    const os = evalResult.metrics.get(p.id)?.operatingState
    return evalResult.live.has(p.id) && os !== 'undervoltage' && os !== 'burned'
  })

  if (symptom === 'all_off' && !criticalFault && litLamps.length > 0) {
    return {
      hasConflict: true,
      kind: 'virtual_lit_real_off',
      title: '虚亮实灭 · 接线拓扑正确，请排查桌面实体器材！',
      summary: `数字孪生仿真显示：闭合开关后 ${litLamps.map((l) => l.id).join('、')} 能够形成完整闭合通路并正常发光。但你的实验台实际“灯全不亮”，说明核心问题大概率是接触不良、灯丝烧断、电池没电或导线断芯。`,
      checklist: HARDWARE_CHECKLIST_ITEMS,
    }
  }

  if ((symptom === 'meter_zero' || symptom === 'meter_reverse') && !criticalFault && !polarityFault) {
    const workingMeters = evalGraph.parts.filter((p) => {
      if (!['ammeter', 'voltmeter', 'galvanometer'].includes(p.kind)) {
        return false
      }
      return evalResult.meters.get(p.id) === '正向偏转'
    })
    if (workingMeters.length > 0) {
      return {
        hasConflict: true,
        kind: 'virtual_ok_meter_issue',
        title: '虚测正常 · 极性与拓扑正确，请排查电表硬件与量程！',
        summary: `数字孪生显示 ${workingMeters.map((m) => m.id).join('、')} 极性与接线均正确且处于正向偏转状态，建议优先排查真实实验台上的接线柱松动、量程过大或电源供电。`,
        checklist: METER_CHECKLIST_ITEMS,
      }
    }
  }

  return {
    hasConflict: false,
    title: '',
    summary: '',
    checklist: [],
  }
}

export type RemediationStep = {
  kind: 'safety' | 'disconnect' | 'connect' | 'part' | 'switch'
  text: string
}

export type RemediationChecklist = {
  steps: RemediationStep[]
  hasChanges: boolean
  removedCount: number
  addedCount: number
}

export function generateRemediationChecklist(
  baseline: { parts: Piece[]; wires: Wire[] },
  current: CircuitGraph
): RemediationChecklist {
  const steps: RemediationStep[] = []
  const allParts = [...baseline.parts, ...current.parts]
  const baseWires = new Map(baseline.wires.map((w) => [pairKey(w[0], w[1]), w]))
  const currWires = new Map(current.wires.map((w) => [pairKey(w[0], w[1]), w]))

  const removedWires = [...baseWires.entries()].filter(([k]) => !currWires.has(k)).map(([, w]) => w)
  const addedWires = [...currWires.entries()].filter(([k]) => !baseWires.has(k)).map(([, w]) => w)

  const baseParts = new Map(baseline.parts.map((p) => [p.id, p]))
  const currParts = new Map(current.parts.map((p) => [p.id, p]))

  const addedParts = current.parts.filter((p) => p.kind !== 'junction' && !baseParts.has(p.id))
  const removedParts = baseline.parts.filter((p) => p.kind !== 'junction' && !currParts.has(p.id))

  const toggledLamps: Piece[] = []
  const rheostatChanges: Piece[] = []
  for (const p of current.parts) {
    const prev = baseParts.get(p.id)
    if (!prev) {
      continue
    }
    if ((p.kind === 'lamp' || p.kind === 'fuse') && prev.closed !== p.closed) {
      toggledLamps.push(p)
    }
    if (p.kind === 'rheostat' && prev.setting !== p.setting) {
      rheostatChanges.push(p)
    }
  }

  const hasChanges =
    removedWires.length > 0 ||
    addedWires.length > 0 ||
    addedParts.length > 0 ||
    removedParts.length > 0 ||
    toggledLamps.length > 0 ||
    rheostatChanges.length > 0

  if (hasChanges) {
    steps.push({
      kind: 'safety',
      text: '【安全规范】操作前先将桌面上的开关全部断开，防止带电插拔造成打火或瞬间短路。',
    })
  }

  for (const p of removedParts) {
    steps.push({
      kind: 'part',
      text: `移除桌面上的多余器材：${p.name} ${p.id}。`,
    })
  }

  for (const p of addedParts) {
    steps.push({
      kind: 'part',
      text: `在桌面新增摆放器材：${partNames[p.kind]}（记作 ${p.id}）。`,
    })
  }

  const allWires = [...baseline.wires, ...current.wires]

  for (const [a, b] of removedWires) {
    steps.push({
      kind: 'disconnect',
      text: `拆掉导线：拔下连接在 ${formatPinFriendly(a, allParts, allWires)} 与 ${formatPinFriendly(b, allParts, allWires)} 之间的导线。`,
    })
  }

  for (const [a, b] of addedWires) {
    steps.push({
      kind: 'connect',
      text: `接上导线：用导线连接 ${formatPinFriendly(a, allParts, allWires)} 和 ${formatPinFriendly(b, allParts, allWires)}。`,
    })
  }

  for (const p of toggledLamps) {
    if (p.kind === 'lamp') {
      steps.push({
        kind: 'part',
        text: p.closed ? `将灯泡 ${p.id} 重新旋紧装回灯座。` : `将灯泡 ${p.id} 从灯座取下。`,
      })
    } else if (p.kind === 'fuse') {
      steps.push({
        kind: 'part',
        text: p.closed ? `更换完好的熔断器 ${p.id}。` : `取下已熔断的熔断器 ${p.id}。`,
      })
    }
  }

  for (const p of rheostatChanges) {
    steps.push({
      kind: 'part',
      text: `调节滑动变阻器 ${p.id} 的滑片至约 ${p.setting ?? 50}% 位置（串联限流时建议先移至阻值最大处）。`,
    })
  }

  if (hasChanges) {
    steps.push({
      kind: 'switch',
      text: '确认接线柱拧紧且无裸露短接后，再闭合开关观察真实灯泡亮灭与电表偏转。',
    })
  }

  return {
    steps,
    hasChanges,
    removedCount: removedWires.length,
    addedCount: addedWires.length,
  }
}

export function symptomLabel(symptom: RealLabSymptom): string {
  return SYMPTOM_OPTIONS.find((item) => item.id === symptom)?.short ?? '实拍排障'
}

export function buildRealLabUserMessage(symptom: RealLabSymptom, symptomNote?: string): string {
  const label = SYMPTOM_OPTIONS.find((item) => item.id === symptom)?.label ?? '请帮我核对接线'
  const extra = symptomNote?.trim() ? `\n补充描述：${symptomNote.trim()}` : ''
  return `【实拍实物电路排障】我在实验台上拍了一张真实接线照片。\n桌面实测现象：${label}${extra}\n请先按照片中的实际接线忠实还原出数字孪生电路，并标注不确定或被遮挡的导线供我核对。`
}

export function buildRealLabSystemAddendum(
  symptom: RealLabSymptom,
  symptomNote: string | undefined,
  inquiryMode: boolean
): string {
  const label = SYMPTOM_OPTIONS.find((item) => item.id === symptom)?.label ?? '请帮我核对接线'
  const extra = symptomNote?.trim() ? `；补充现象：${symptomNote.trim()}` : ''
  return [
    '',
    '## 【虚实融合实验台 · 实拍实物电路数字孪生规约】',
    `本轮用户上传的是**真实物理实验桌实拍照片**（非印刷试卷图）。学生报告的桌面真实现象为：「${label}」${extra}。`,
    '请严格按以下步骤处理：',
    '1. **忠实还原真实接法（绝对不要自动帮学生改对！）**：识别照片里的干电池组、开关、小灯泡、电流表/电压表、定值电阻或滑动变阻器，调用 compose_circuit 或 edit_circuit 按照片中**真实的连接关系**搭出数字孪生电路。哪怕照片里接成了短路、断路、局部短接、电流表并接电源或电表反接，也要原样还原出来！',
    '2. **登记孪生核对信息**：画完电路后，立即调用 register_real_lab_twin 工具，填写 recognizedSummary（一句话汇总识别到的器材与主要接法）和 uncertainNotes（数组，诚实列出照片中因导线交叉、遮挡、反光或角度原因不太确定的接线点，如“右上角红线与黑线交叉，暂按接至 L2.a 还原，请对照桌面核对”）。',
    '3. **虚实结合的中文回复**：先简明列出识别到的器材清单和需要学生对照桌面 10 秒核对的存疑线；然后根据桌面现象给出初步排查方向：',
    inquiryMode
      ? '   - 注意：当前同时开启了【探究模式】，如果存在错接，请不要直接替学生改图，而是引导他点击确认后自己先在数字孪生画布上试改验证通路！'
      : '   - 若孪生图发现明确错接，说明原因并邀请学生确认后在画布上试改验证；若孪生图本身通路正常但桌面灯不亮，提示学生注意“虚亮实灭”背后的接触不良、灯丝断路或电池电量问题。',
  ].join('\n')
}
