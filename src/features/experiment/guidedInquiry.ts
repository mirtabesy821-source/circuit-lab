import { currentMeasurement } from './currentMeasurement.js'
import { pairKey, templateWorkspace, type CircuitGraph, type InquiryPrompt, type InquiryStep } from './editorGraph.js'
import { type inspectCircuit } from './inspectCircuit.js'

function wireIdsAt(graph: CircuitGraph, id: string) {
  return graph.wires.filter(wire => wire.some(pin => pin.split('.')[0] === id))
    .map(([a, b]) => pairKey(a, b))
}

export function guideForCircuit(graph: CircuitGraph, inspection: ReturnType<typeof inspectCircuit>, prediction: InquiryPrompt): InquiryPrompt {
  const fault = inspection.findings.find(f => /^(bypass|meter-short|polarity|loose):/.test(f.id))
  if (fault) {
    const id = fault.pin.split('.')[0]
    const loose = fault.id.startsWith('loose:')
    const suspect = loose ? '接线中断的位置' : '两端接线需要核对的元件'
    const observation = fault.id.startsWith('bypass:') ? '有一条导电旁路跨过了它的两端'
      : fault.id.startsWith('meter-short:') ? '电流表两端分别连到了电源两极'
      : loose ? '有一处接线未接入完整通路' : '电表两端的实际极性与接线柱标记相反'
    return {
      question: '检查当前电路，找出一处接线问题，并用图上的证据说明原因。', options: [], steps: [{
        question: `沿图追线，点出${suspect}。也可以输入图中编号。`,
        answer: id, evidenceIds: [id], clueIds: [id],
        retry: `再从 ${id} 附近追一段，看看它的接线能否支持你的判断。`,
        hints: ['从电源出发，分别追踪导线到了哪些端子。', `重点看高亮位置 ${id} 的接线。`],
      }, {
        question: `你在 ${id} 处找到了什么接线证据？`,
        answer: observation, options: ['灯泡的亮暗足以确定故障位置', observation, '只要开关闭合，每个元件都会正常工作'],
        retry: `只看亮灭还不能确定接法。请回到 ${id}，沿接线端确认导线实际接向哪里。`,
        hints: ['区分看到的现象和可以在图上指出的接线。', `依次沿 ${id} 附近的每条导线追踪它的另一端。`], clueIds: [id],
      }],
    }
  }
  const meters = graph.parts.filter(p => p.kind === 'ammeter')
  if (meters.length === 1) {
    const meter = meters[0]
    const trace = currentMeasurement(graph, meter, inspection)
    if (trace.kind === 'main' || (trace.kind === 'series' && trace.targets.length)) {
      const measured = trace.kind === 'main' ? '干路电流' : `通过 ${trace.targets.join('、')} 的电流`
      const loads = graph.parts.filter(p => ['lamp', 'resistor', 'motor'].includes(p.kind))
      const options = [...new Set(['干路电流', ...loads.slice(0, 2).map(p => `通过 ${p.id} 的电流`), measured])]
      // In an unbranched loop the line and load currents are identical.
      const branched = trace.kind === 'main' || loads.some(p => !trace.targets.includes(p.id))
      if (branched && trace.wires.size) {return {
        question: `电流表 ${meter.id} 测的是哪一段电路的电流？请在图上找出依据。`,
        options: [], steps: [{
          question: `从 ${meter.id} 的接线端向两边追线，它测的是哪一处的电流？`,
          options, answer: measured,
          retry: '从表的一端向外走到第一个分支点，看看这段路上有哪些元件。',
          hints: ['先找到表的两个接线端。', '沿高亮处向外追线，走到分支点就停下。'], clueIds: [meter.id],
        }, {
          question: `请点一段与 ${meter.id} 在同一条无分叉路径上的导线，作为判断依据。`,
          answer: `所选导线与 ${meter.id} 之间没有分支点`, evidenceIds: [...trace.wires],
          retry: '在所选导线和电流表之间遇到分支点了吗？从表的一端重新追线。',
          hints: ['可以从表的任意一端出发。', '找一段直接接到高亮电流表的导线。'], clueIds: [meter.id],
        }],
      }}
    }
  }
  const sw = graph.parts.find(p => p.kind === 'switch' && !p.closed)
  if (sw && wireIdsAt(graph, sw.id).length) {return {
    ...prediction, thenPredict: true, steps: [{
      question: `先沿图追线。点一段直接连到开关 ${sw.id} 的导线，看它通向哪里。`,
      answer: `找到了直接连到 ${sw.id} 的导线`, evidenceIds: wireIdsAt(graph, sw.id), clueIds: [sw.id],
      retry: `沿这段导线找到两个端点，其中一个端点接在 ${sw.id} 上吗？`,
      hints: [`找到开关 ${sw.id} 两侧的接线端。`, '从高亮开关的一端沿线走，点到下一处接线点之前的那段线。'],
    }],
  }}
  return prediction
}

export function currentInquiryExample(): CircuitGraph {
  const graph = templateWorkspace({ action: 'open_experiment', circuit: 'parallel_current_measurement', meterPosition: 'main' }).graphs[0]
  graph.title = '两条支路的电流'
  graph.parts = graph.parts.map(p => p.id === 'S' ? { ...p, closed: true }
    : p.id === 'L1' ? { ...p, params: { resistance: 15, ratedVoltage: 3 } } : p)
  graph.inquiry = {
    question: '开关已闭合，电流表 A 示数为 0.50 A，通过 L₁ 的电流为 0.20 A。通过 L₂ 的电流是多少？',
    options: [], steps: [{
      question: '先读图。经过哪些灯的电流会经过电流表 A？',
      options: ['只有 L₁', '两盏灯的电流都经过 A', '只有 L₂'], answer: '两盏灯的电流都经过 A',
      alternatives: ['A 测干路', 'A 测干路电流', '电流表 A 测干路电流', '干路', '干路电流', '两盏灯', 'L1和L2', 'A在干路上', 'A测的是干路电流'],
      evidenceIds: ['Jright1'], clueIds: ['L2', 'A'],
      retry: '从 L₂ 右端沿线追踪，在两路电流汇合的接线点点一下，再看汇合后的路是否经过 A。',
      hints: ['分别从两盏灯的右端出发，看两条路在哪里相遇。', '沿高亮的 L₂ 右端向右走，找到接有三段导线的点。'],
    }, {
      question: '把通过 L₂ 的电流写成 I₂。0.50 A、0.20 A 和 I₂ 满足什么等式？',
      answer: '0.50 = 0.20 + I₂', alternatives: ['I₂ = 0.50 - 0.20', '0.50 - I₂ = 0.20', 'I = I₁ + I₂', '干路电流等于两支路电流之和', '两支路电流相加', '两支路电流之和'],
      retry: '在刚才的汇合点，两股电流合成一股。0.50 A 和 0.20 A 中，哪个数已经包含另一条支路的电流？',
      hints: ['先把干路读数放在等号一边。', '把两条支路的电流写在等号的同一边。'], clueIds: ['Jright1'],
    }, {
      question: '通过 L₂ 的电流是多少？请写出数值和单位。',
      answer: '0.30 A', alternatives: ['300 mA'],
      retry: '用干路电流减去已知支路电流，再检查单位。',
      hints: ['把已知的两个数代入刚才的等式。', '两路电流均大于零，结果应小于干路的 0.50 A。'], clueIds: ['L2'],
    }],
  }
  return graph
}

function normalizeAnswer(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/[。.!！]$/, '')
    .replace(/[−－]/g, '-').replace(/毫安(?:培)?/g, 'ma').replace(/安(?:培)?/g, 'a')
    .replace(/\d+(?:\.\d+)?/g, n => String(Number(n)))
}

function matches(step: InquiryStep, text: string) {
  const normalize = (s: string) => {
    const value = normalizeAnswer(s)
    if (!value.includes('=')) {return value}
    return value.replace(/(\d)a(?=[+=-]|$)/g, '$1').split('=')
      .map(side => side.split('+').sort().join('+')).sort().join('=')
  }
  const value = normalize(text)
  return [step.answer, ...(step.alternatives ?? [])].some(answer => normalize(answer) === value)
}

export function assessInquiryAnswer(steps: InquiryStep[], answers: string[], text: string, evidence?: string): string[] | undefined {
  const pending = steps.slice(answers.length)
  if (!pending.length) {return undefined}
  const step = pending[0]
  if (evidence) {return step.evidenceIds?.includes(evidence) ? [...answers, step.answer] : undefined}
  if (matches(step, text)) {return [...answers, text.trim()]}
  const clauses = text.split(/[，,。；;\n]+/).map(s => s.trim().replace(/^(?:所以|因此|由此|则)/, '')
    .replace(/^(?:[IL][₂2]|通过\s*L[₂2]\s*的电流)(?:的电流)?\s*(?:是|为|等于|=)\s*(?=[\d.]+\s*(?:[mM]?[aA]|毫?安)\s*$)/i, '')).filter(Boolean)
  const chain = clauses.at(-1)?.normalize('NFKC').split('=')
  if (chain?.length === 3 && pending.length === clauses.length + 1) {
    clauses.splice(-1, 1, chain[0] + '=' + chain[1], chain[2])
  }
  if (clauses.length === pending.length && pending.every((s, i) => matches(s, clauses[i]))) {
    return [...answers, ...clauses]
  }
  return undefined
}
