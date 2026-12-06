import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const sourceRoot = new URL('../src/', import.meta.url).href
const resolver = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(sourceRoot) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
})

const { applyEdits, emptyGraph, templateWorkspace } =
  await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { executeCircuitTool, getCircuitClientTools } =
  await import('../src/features/experiment/circuitTools.ts')
const {
  detectVirtualRealConflict,
  generateRemediationChecklist,
} = await import('../src/features/experiment/realLab.ts')
resolver.deregister()

test('detectVirtualRealConflict flags virtual-lit/real-off hardware issues and suppresses when wiring fault exists', () => {
  const parallel = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_parallel',
    switchPosition: 'main',
  }).graphs[0]

  // Healthy topology + real bench "all_off" -> hardware troubleshooting branch
  const conflict = detectVirtualRealConflict(parallel, inspectCircuit(parallel), 'all_off')
  assert.equal(conflict.hasConflict, true)
  assert.equal(conflict.kind, 'virtual_lit_real_off')
  assert.equal(conflict.checklist.length, 4)

  // Shorted topology + real bench "all_off" -> wiring fault (not hardware conflict)
  const shorted = applyEdits(parallel, [{ op: 'connect', from: 'E.a', to: 'E.b' }])
  const noConflict = detectVirtualRealConflict(shorted, inspectCircuit(shorted), 'all_off')
  assert.equal(noConflict.hasConflict, false)

  // Healthy meter polarity + real bench "meter_reverse" -> meter hardware branch
  const meterGraph = templateWorkspace({
    action: 'open_experiment',
    circuit: 'parallel_current_measurement',
    meterPosition: 'branch1',
  }).graphs[0]
  const meterConflict = detectVirtualRealConflict(
    meterGraph,
    inspectCircuit(meterGraph),
    'meter_reverse'
  )
  assert.equal(meterConflict.hasConflict, true)
  assert.equal(meterConflict.kind, 'virtual_ok_meter_issue')
})

test('a healthy virtual voltmeter flags a zero or reversed bench reading', () => {
  const circuit = applyEdits(emptyGraph(), [
    { op: 'add', kind: 'cell', id: 'E', x: 120, y: 220 },
    { op: 'add', kind: 'resistor', id: 'R', x: 120, y: 125 },
    { op: 'add', kind: 'voltmeter', id: 'V', x: 120, y: 30 },
    { op: 'connect', from: 'E.a', to: 'R.a' },
    { op: 'connect', from: 'R.b', to: 'E.b' },
  ])
  for (const [plus, minus, voltage, expected] of [
    ['R.a', 'R.b', 3, true],
    ['R.b', 'R.a', 3, false],
    ['R.a', 'R.a', 3, false],
    ['R.a', 'R.b', 6, false],
  ]) {
    const graph = applyEdits(circuit, [
      { op: 'configure', id: 'E', params: { voltage } },
      { op: 'configure', id: 'V', params: { range: '3' } },
      { op: 'connect', from: 'V.a', to: plus },
      { op: 'connect', from: 'V.b', to: minus },
    ])
    const inspection = inspectCircuit(graph)
    for (const symptom of ['meter_zero', 'meter_reverse']) {
      assert.equal(detectVirtualRealConflict(graph, inspection, symptom).hasConflict, expected)
    }
  }
})

test('generateRemediationChecklist produces safety-first desktop wire changes with friendly terminal names', () => {
  const baseSeries = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_series',
    switchPosition: 'main',
  }).graphs[0]

  // Baseline has an accidental short across L1
  const brokenBaseline = applyEdits(baseSeries, [{ op: 'connect', from: 'L1.a', to: 'L1.b' }])
  const baseline = { parts: brokenBaseline.parts, wires: brokenBaseline.wires }

  // Student fixes it on the digital twin by removing the bypass wire and connecting a new check wire if needed
  const repaired = applyEdits(brokenBaseline, [{ op: 'disconnect', from: 'L1.a', to: 'L1.b' }])
  const checklist = generateRemediationChecklist(baseline, repaired)

  assert.equal(checklist.hasChanges, true)
  assert.equal(checklist.removedCount, 1)
  assert.equal(checklist.addedCount, 0)
  assert.equal(checklist.steps[0].kind, 'safety')
  assert.equal(checklist.steps[1].kind, 'disconnect')
  assert.match(checklist.steps[1].text, /L1（L1左/)
  assert.match(checklist.steps[1].text, /L1（L1右/)
  assert.equal(checklist.steps.at(-1)?.kind, 'switch')
})

test('register_real_lab_twin records recognition summary and uncertain wires', () => {
  const tools = getCircuitClientTools({ realLabMode: true })
  assert.ok(tools.some((t) => t.name === 'register_real_lab_twin'))

  const ws = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_parallel',
    switchPosition: 'main',
  })
  const outcome = executeCircuitTool(
    'register_real_lab_twin',
    {
      recognizedSummary: '识别到 1 节电池、开关 S、两盏灯 L1 与 L2 并联。',
      uncertainNotes: ['右上角黑线与红线交叉，暂按接至 L2.b 还原'],
    },
    ws,
    { realLabMode: true }
  )
  assert.equal(outcome.isError, false)
  assert.equal(
    outcome.workspace.graphs[0].realLab?.recognizedSummary,
    '识别到 1 节电池、开关 S、两盏灯 L1 与 L2 并联。'
  )
  assert.deepEqual(outcome.workspace.graphs[0].realLab?.uncertainNotes, [
    '右上角黑线与红线交叉，暂按接至 L2.b 还原',
  ])
})
