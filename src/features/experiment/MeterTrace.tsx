import { pairKey, type CircuitGraph } from './editorGraph.js'
import type { inspectCircuit } from './inspectCircuit.js'
import { voltageMeasurement } from './meterMeasurement.js'
import { currentMeasurement } from './currentMeasurement.js'
import { displayPartName } from './partParams.js'
import { pinBadge } from './pinLabels.js'
import styles from './CircuitCanvas.module.css'

type TraceMark = 'positive' | 'negative' | 'common' | 'branch'

export function measureOnCanvas(
  graph: CircuitGraph, inspection: ReturnType<typeof inspectCircuit>, id: string | undefined,
  aliases: Map<string, string>
) {
  const meter = id && graph.parts.find(p => p.id === id)
  if (!meter || !['voltmeter', 'ammeter', 'galvanometer'].includes(meter.kind)) {
    return
  }
  const parts = new Map(graph.parts.map(part => [part.id, part]))
  const labels = Object.fromEntries(graph.parts.map(part => {
    const label = aliases.get(part.id) ?? part.id
    const title = displayPartName(part, graph.parts)
    return [part.id, title.includes(part.id) ? title.replace(part.id, label) : title + ' ' + label]
  }))
  const names = (ids: string[]) => ids.map(id => labels[id]).join('、')
  const pins = new Map<string, TraceMark>(), wires = new Map<string, TraceMark>()
  const voltage = meter.kind === 'voltmeter'
  const measured = new Map<string, 'direct' | 'series' | 'branch'>()
  const voltageTargets: string[] = []
  const schematic = inspection.schematic.has(meter.id)
  let reading = schematic ? '仅检查接线' : inspection.metrics.get(meter.id)?.meterDisplay ?? '待测'
  let description: string | undefined
  if (voltage) {
    const result = voltageMeasurement(graph, meter, inspection)
    for (const pin of result.positivePins) {
      pins.set(pin, result.state === 'same-node' ? 'common' : 'positive')
    }
    for (const pin of result.negativePins) {
      pins.set(pin, result.state === 'same-node' ? 'common' : 'negative')
    }
    for (const [a, b] of graph.wires) {
      const mark = pins.get(a)
      if (mark && mark === pins.get(b)) {
        wires.set(pairKey(a, b), mark)
      }
    }
    const direct = result.targetIds
    for (const target of direct) {
      measured.set(target, 'direct')
      voltageTargets.push(labels[target])
    }
    for (const group of result.seriesGroups) {
      for (const member of group) {
        measured.set(member, 'series')
      }
      voltageTargets.push(names(group) + '（串联整段）')
    }
    if (result.state === 'disconnected') {
      const loose = result.missing.length === 2 ? '两个接线柱均' : result.missing[0] === 'a' ? '正接线柱' : '负接线柱'
      description = loose + '未接入电路，请接好表笔再测量。'
      reading = '待接线'
    } else if (result.state === 'same-node') {
      description = '两个表笔接在同一节点，两端电压为零。'
      if (!schematic) {
        reading = '0 V'
      }
    } else {
      if (!voltageTargets.length) {
        const endpoint = (node: Set<string>, fallback: string) => {
          for (const pin of node) {
            const p = parts.get(pin.split('.')[0])
            if (p?.nodeLabel) {
              return p.nodeLabel
            }
            if (p && p.id !== id && p.kind !== 'junction') {
              return pinBadge(pin, p, undefined, aliases.get(p.id) ?? p.id).text
            }
          }
          return fallback
        }
        description = '测量' + endpoint(result.positivePins, '正表笔所在节点') + '与' +
          endpoint(result.negativePins, '负表笔所在节点') + '之间的电压。'
      }
      if (!schematic && (!inspection.pinPotentials.has(meter.id + '.a') ||
          !inspection.pinPotentials.has(meter.id + '.b'))) {
        reading = '电势未确定'
      }
    }
  } else {
    const branch = currentMeasurement(graph, meter, inspection)
    for (const pin of branch.pins) {
      pins.set(pin, 'branch')
    }
    for (const key of branch.wires) {
      wires.set(key, 'branch')
    }
    for (const target of branch.targets) {
      measured.set(target, 'branch')
    }
    switch (branch.kind) {
      case 'series':
        description = '测量流过' + names(branch.targets) + '的支路电流。'
        break
      case 'main':
        description = '与' + names(branch.targets) + '串联，测量干路总电流。'
        break
      case 'disconnected':
        description = '电流表尚未接入完整支路。'
        reading = '待接线'
        break
      case 'bypassed':
        description = '两个接线柱被导线旁路，电流可绕过电表。'
        break
      case 'supplyShort':
        description = '电表直接跨在电源两端，形成短路。请断开回路，将电表串入待测支路。'
        reading = '电源短路'
        break
      case 'acrossSupply':
        description = '电表直接跨在电源两端，读数是流过电表自身的电流。测负载电流时，请将电表串入相应支路。'
        break
      case 'branch':
        description = '测量高亮支路中的电流。'
        break
    }
    if (branch.interrupted.length) {
      description += names(branch.interrupted) + ' 处断开。'
    }
  }
  return { id: meter.id, title: labels[meter.id], voltage, pins, wires, measured, voltageTargets, reading, description }
}

type MeterTrace = NonNullable<ReturnType<typeof measureOnCanvas>>

export function MeterTraceCard({ trace, onClose, onSettings }: {
  trace: MeterTrace
  onClose: () => void
  onSettings: () => void
}) {
  return (
    <section className={styles.meterCard} data-has-targets={trace.voltageTargets.length > 0 || undefined} aria-label="电表测量状态">
      <div className={styles.meterStatus} role="status">
        {trace.voltageTargets.length > 0 && (
          <div className={styles.meterTargets}>
            <strong>测量对象</strong>
            {trace.voltageTargets.map(target => <span key={target}>{target}</span>)}
          </div>
        )}
        <div className={styles.meterHeading}>
          <strong>{trace.title}</strong>
          {trace.voltageTargets.length > 0 && <span>两端电压</span>}
          <span className={styles.meterValue}>{trace.reading}</span>
        </div>
        {trace.description && <p>{trace.description}</p>}
      </div>
      <div className={styles.meterKey}>
        {trace.voltage ? trace.pins.get(trace.id + '.a') === 'common' ? (
          <span data-trace="common">同一节点</span>
        ) : (
          <><span data-trace="positive">正表笔</span><span data-trace="negative">负表笔</span></>
        ) : <span data-trace="branch">测量支路</span>}
      </div>
      <div className={styles.meterActions}>
        <button type="button" onClick={onSettings}>设置电表</button>
        <button type="button" aria-label="收起测量状态" onClick={onClose}>收起</button>
      </div>
    </section>
  )
}
