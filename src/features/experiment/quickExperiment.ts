import { partPosition } from './board.js'
import { applyEdits, templateWorkspace, type Edit, type Workspace } from './editorGraph.js'
import { RHEOSTAT_WIPER_Y } from './teachingParts.js'

const series = { action: 'open_experiment', circuit: 'two_lamps_series', switchPosition: 'main' } as const
const parallel = { ...series, circuit: 'two_lamps_parallel' } as const
const templates = {
  series,
  parallel,
  fault: parallel,
  slider: series,
  meter: { action: 'open_experiment', circuit: 'voltmeter_ammeter_resistance', connection: 'external' },
} as const
export type QuickExperimentKind = keyof typeof templates

export function quickExperiment(kind: QuickExperimentKind): Workspace {
  const workspace = templateWorkspace(templates[kind])
  const graph = workspace.graphs[0]
  const edits: Edit[] = []
  if (kind === 'series') {
    edits.push({ op: 'configure', id: 'E', params: { voltage: 6 } })
  } else if (kind === 'fault') {
    graph.title = '排障 · 不亮的灯泡'
    edits.push({ op: 'disconnect', from: 'L2.b', to: 'Jright2.a' })
  } else if (kind === 'slider') {
    graph.title = '滑动变阻器调光'
    // 让滑片接线柱与右侧接线点齐平，固定端与灯泡齐平。
    const offset = { x: 0, y: -RHEOSTAT_WIPER_Y }
    edits.push(
      { op: 'remove', id: 'L2' },
      { op: 'move', id: 'L1', ...partPosition(1, 0, 2, offset) },
      { op: 'add', id: 'Rp', kind: 'rheostat', ...partPosition(1, 1, 2, offset) },
      { op: 'connect', from: 'L1.b', to: 'Rp.a' },
      { op: 'connect', from: 'Rp.d', to: 'Jright1.a' }
    )
  }
  if (kind === 'slider' || kind === 'meter') {
    edits.push({ op: 'adjust', id: 'Rp', value: 100 })
  }
  if (edits.length) {
    const { parts, wires } = applyEdits(graph, edits)
    graph.parts = parts
    graph.wires = wires
  }
  return workspace
}
