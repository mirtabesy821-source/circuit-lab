import { currentMeasurement } from './currentMeasurement.js'
import { isSupply, pairKey, terminals, type CircuitGraph, type Piece, type Wire } from './editorGraph.js'
import type { inspectCircuit } from './inspectCircuit.js'
import { formatCurrent, formatVoltage, resolvedParams } from './partParams.js'
import { formatPinShort, resolveWireEndpointLabels } from './pinLabels.js'

export type WireFlowCategory = 'live' | 'short' | 'bypass' | 'blocked' | 'voltmeter' | 'idle' | 'schematic'

export function wireFlowDisplay(wire: Wire, inspection: ReturnType<typeof inspectCircuit>): {
  flowKind?: 'live' | 'short' | 'zero'
  direction?: 1 | -1
  arrowDirection?: 1 | -1
} {
  const key = pairKey(...wire)
  const short = inspection.shortDirections.get(key)
  const direction = short ?? inspection.directions.get(key)
  if (direction) {
    const flowKind = short || inspection.bypassWires.has(key) ? 'short' : 'live'
    return { flowKind, direction, arrowDirection: direction }
  }
  if (inspection.live.has(key) || wire.some(pin => inspection.schematic.has(pin.split('.')[0]))) {
    return {}
  }
  // A static marker follows the probe path, or the wire's stored order when no path is available.
  return { flowKind: 'zero', arrowDirection: inspection.blockedDirections.get(key) ?? 1 }
}

export function zeroCurrentVoltmeterWires(graph: CircuitGraph, inspection: ReturnType<typeof inspectCircuit>) {
  const wires = new Set<string>()
  const meters = graph.parts.filter(p => p.kind === 'voltmeter' && !inspection.schematic.has(p.id))
  if (!meters.length) {
    return wires
  }
  const connectedPins = new Set(graph.wires.flat())
  const junctions = new Set(graph.parts.filter(p => p.kind === 'junction').flatMap(terminals))
  for (const meter of meters) {
    const pins = terminals(meter)
    if (resolvedParams(meter).internalResistance && inspection.metrics.get(meter.id)?.current !== 0 &&
        pins.every(pin => connectedPins.has(pin))) {
      continue
    }
    for (const pin of pins) {
      junctions.add(pin)
    }
    for (const key of currentMeasurement(graph, meter, inspection).wires) {
      if (!inspection.live.has(key) && !inspection.shortDirections.has(key)) {
        wires.add(key)
      }
    }
  }
  // At a junction, if all other leads carry zero current, so does the remaining lead.
  const pending: string[] = []
  const remaining = new Map<string, Set<string>>()
  for (const [a, b] of graph.wires) {
    const meterLead = wires.has(pairKey(a, b))
    for (const [pin, other] of [[a, b], [b, a]]) {
      if (!junctions.has(pin)) {
        continue
      }
      if (meterLead) {
        pending.push(pin)
      } else {
        const adjacent = remaining.get(pin) ?? new Set<string>()
        adjacent.add(other)
        remaining.set(pin, adjacent)
      }
    }
  }
  for (let i = 0; i < pending.length; i++) {
    const pin = pending[i]
    const adjacent = remaining.get(pin)
    if (adjacent?.size !== 1) {
      continue
    }
    const [other] = adjacent
    const key = pairKey(pin, other)
    if (inspection.live.has(key) || inspection.shortDirections.has(key)) {
      continue
    }
    wires.add(key)
    adjacent.clear()
    if (remaining.get(other)?.delete(pin)) {
      pending.push(other)
    }
  }
  return wires
}

export type WireStatusInfo = {
  key: string
  from: string
  to: string
  endpointsText: string
  category: WireFlowCategory
  colorName: string
  badgeText: string
  currentText: string
  directionText?: string
  potentialText?: string
  summary: string
  suggestion?: string
  changed: boolean
}

function blockedReason(
  inspection: ReturnType<typeof inspectCircuit>,
  partMap: Map<string, Piece>,
  graph: CircuitGraph
): { summary: string; suggestion?: string } {
  const reasons: string[] = []
  let suggestion: string | undefined
  for (const pin of inspection.blockedPins) {
    const dot = pin.indexOf('.')
    const id = dot >= 0 ? pin.slice(0, dot) : pin
    const part = partMap.get(id)
    if (!part) {
      continue
    }
    const metric = inspection.metrics.get(id)
    if (part.kind === 'switch' && !part.closed) {
      reasons.push(`开关 ${part.id} 处于断开状态`)
      suggestion ??= `点击开关 ${part.id} 将其闭合，观察通路变化。`
    } else if (part.kind === 'lamp' && !part.closed) {
      reasons.push(`灯泡 ${part.id} 已取下`)
      suggestion ??= `点击灯泡 ${part.id} 将其装回灯座。`
    } else if (part.kind === 'fuse' && (!part.closed || metric?.operatingState === 'blown')) {
      reasons.push(`熔断器 ${part.id} 已熔断`)
      suggestion ??= `先排查过流原因，再点击 ${part.id} 更换熔断器。`
    } else if (metric?.operatingState === 'burned') {
      reasons.push(`${part.name} 已过压烧毁断路`)
      suggestion ??= '断开开关，调整电源电压或串入分压电阻后复位重试。'
    } else if (part.kind === 'voltmeter') {
      reasons.push(`电压表 ${part.id} 内阻极大，串入后相当于断路`)
      suggestion ??= '电压表应并联在被测元件两端，不能串联在工作支路中。'
    } else if (part.kind === 'capacitor') {
      reasons.push(`电容器 ${part.id} 在直流稳态下隔断电流`)
    } else if (part.kind === 'diode' || part.kind === 'led') {
      reasons.push(`${part.name} 反向截止`)
      suggestion ??= `断开开关后对调 ${part.id} 的两根引线。`
    } else if (part.kind === 'changeover') {
      reasons.push(`单刀双掷开关 ${part.id} 当前掷向未接通该支路`)
    } else if (part.kind === 'junction') {
      const label = formatPinShort(pin, graph.parts, graph.wires)
      reasons.push(`${label} 处导线末端悬空未接后续导线`)
      suggestion ??= `从 ${label} 补接导线构成闭合回路。`
    } else {
      reasons.push(`${part.id} 处端子未接通`)
    }
  }
  const openFinding = inspection.findings.find(
    (f) => f.id.startsWith('open:') || f.id.startsWith('loose:') || f.id.startsWith('meter-series:')
  )
  const unique = [...new Set(reasons)]
  return {
    summary: unique.length
      ? `电源电压沿导线到达此段，但前方在 ${unique.slice(0, 2).join('、')} 处受阻，未能构成闭合回路。`
      : '电流探路到达此段后前方断开，当前支路没有形成闭合回路。',
    suggestion: suggestion ?? openFinding?.correction,
  }
}

/** Generate human-readable electrical status metadata for a clicked or inspected wire. */
export function describeWireStatus(
  wire: Wire,
  graph: CircuitGraph,
  inspection: ReturnType<typeof inspectCircuit>,
  meterWires = zeroCurrentVoltmeterWires(graph, inspection)
): WireStatusInfo {
  const [from, to] = wire
  const key = pairKey(from, to)
  const partMap = new Map(graph.parts.map((p) => [p.id, p]))
  const [fromLabel, toLabel] = resolveWireEndpointLabels(from, to, graph.parts, graph.wires)
  const endpointsText = `${fromLabel} ↔ ${toLabel}`
  const changed = Boolean(graph.changes?.wires.includes(key))

  const liveDir = inspection.directions.get(key)
  const shortDir = inspection.shortDirections.get(key)
  const blockedDir = inspection.blockedDirections.get(key)
  const amps = inspection.wireCurrents.get(key)
  const isAC = graph.parts.some((p) => p.kind === 'ac')

  const potential = inspection.pinPotentials.get(from) ?? inspection.pinPotentials.get(to)
  const potentialText =
    potential !== undefined && !isAC ? `节点电势约 ${formatVoltage(potential)}` : undefined

  const formatDir = (dir: 1 | -1 | undefined) => {
    if (isAC) {
      return '交流电（电流方向随时间周期交变）'
    }
    if (!dir) {
      return undefined
    }
    return dir === 1 ? `${fromLabel} → ${toLabel}` : `${toLabel} → ${fromLabel}`
  }

  const fromId = from.split('.')[0]
  const toId = to.split('.')[0]
  if (inspection.schematic.has(fromId) || inspection.schematic.has(toId)) {
    return {
      key,
      from,
      to,
      endpointsText,
      category: 'schematic',
      colorName: '深灰色',
      badgeText: '原理图接线',
      currentText: '按题设分析',
      summary: '该回路包含多电源、变压器或电磁继电器，当前视图用于核对接线关系。',
      changed,
    }
  }

  if (shortDir) {
    const shortFinding = inspection.findings.find(
      (f) => f.id.startsWith('short:') || f.id.startsWith('meter-short:')
    )
    return {
      key,
      from,
      to,
      endpointsText,
      category: 'short',
      colorName: '红色',
      badgeText: '电源短路',
      currentText: amps !== undefined ? formatCurrent(amps) : '短路大电流',
      directionText: formatDir(shortDir),
      potentialText,
      summary:
        shortFinding?.reason ??
        '导线构成了直接连通电源两极的低阻旁路，电流绕过用电器形成危险短路。',
      suggestion:
        shortFinding?.correction ?? '立即断开开关，移除直接跨接电源两极的导线。',
      changed,
    }
  }

  if (inspection.live.has(key) && inspection.bypassWires.has(key)) {
    const bypassTargets = inspection.findings
      .filter((f) => f.id.startsWith('bypass:') && f.bypassPath?.includes(key))
      .map((f) => f.id.slice('bypass:'.length))
    return {
      key,
      from,
      to,
      endpointsText,
      category: 'bypass',
      colorName: '红色',
      badgeText: '局部短接',
      currentText: amps !== undefined ? formatCurrent(amps) : '有电流',
      directionText: formatDir(liveDir),
      potentialText,
      summary: bypassTargets.length
        ? `该导线构成了局部短接旁路，电流绕过了 ${bypassTargets.join('、')}。`
        : '该导线构成了局部短接旁路，电流未经过被短接的用电器。',
      suggestion: '检查跨接在用电器两端的导线，若非实验需要请移除该旁路。',
      changed,
    }
  }

  if (inspection.live.has(key)) {
    const hasSupply = graph.parts.some(isSupply)
    return {
      key,
      from,
      to,
      endpointsText,
      category: 'live',
      colorName: '绿色',
      badgeText: '正常电流',
      currentText: amps !== undefined ? formatCurrent(amps) : hasSupply ? '通路有电流' : '0 A',
      directionText: formatDir(liveDir),
      potentialText,
      summary:
        amps !== undefined
          ? `当前导线处于闭合工作通路中，实测流过电流 ${formatCurrent(amps)}。`
          : '当前导线处于闭合工作通路中，正常传输电流。',
      changed,
    }
  }

  if (meterWires.has(key)) {
    return {
      key, from, to, endpointsText, changed, potentialText,
      category: 'voltmeter',
      colorName: '橙色虚线',
      badgeText: '电压表支路',
      currentText: '0 A',
      summary: '电压表测量两端的电势差，此段导线的电流为零。',
    }
  }

  if (blockedDir) {
    const { summary, suggestion } = blockedReason(inspection, partMap, graph)
    return {
      key,
      from,
      to,
      endpointsText,
      category: 'blocked',
      colorName: '橙色虚线',
      badgeText: '断路受阻',
      currentText: '0 A（断路）',
      potentialText,
      summary,
      suggestion,
      changed,
    }
  }

  const openSwitches = graph.parts.filter((p) => p.kind === 'switch' && !p.closed).map((p) => p.id)
  const idleFinding = inspection.findings.find(
    (f) => f.id.startsWith('isolated:') || f.id.startsWith('equal:') || f.id.startsWith('open:')
  )
  return {
    key,
    from,
    to,
    endpointsText,
    category: 'idle',
    colorName: '橙色虚线',
    badgeText: '未通电',
    currentText: '0 A',
    potentialText,
    summary: openSwitches.length
      ? `开关 ${openSwitches.join('、')} 断开或该段与电源未构成有效回路，当前导线没有电流。`
      : idleFinding?.reason ?? '当前导线两端无电势差或所在支路未接通电源，没有电流流过。',
    suggestion: openSwitches.length
      ? `可尝试闭合开关 ${openSwitches[0]} 观察电流路径变化。`
      : idleFinding?.correction,
    changed,
  }
}
