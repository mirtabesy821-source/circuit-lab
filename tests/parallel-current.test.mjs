import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { parseCircuitBlock } from '../src/features/experiment/contract.ts'

const hooks = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.includes('/features/experiment/') && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
})
const { loadTeachingSkill } = await import('../src/features/experiment/teachingSkill.ts')
const { applyEdits, templateWorkspace } = await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { routeCircuit } = await import('../src/features/experiment/wireRoute.ts')
hooks.deregister()

const command = (meterPosition) => ({ action: 'open_experiment', circuit: 'parallel_current_measurement', meterPosition })
for (const position of ['branch1', 'branch2', 'main']) {
  test(`parallel-current measurement at ${position} preserves the three rows and measures the requested path`, () => {
    const graph = templateWorkspace(parseCircuitBlock(JSON.stringify(command(position)))).graphs[0]
    const parts = Object.fromEntries(graph.parts.map(p => [p.id, p]))
    assert.equal(graph.parts.filter(p => p.kind === 'ammeter').length, 1)
    assert.equal(parts.S.closed, false)
    assert.equal(inspectCircuit(graph).live.size, 0)
    assert.ok(parts.L1.y < parts.L2.y && parts.L2.y < parts.S.y)
    assert.equal(parts.L1.x, parts.L2.x)
    assert.equal(parts.S.y, parts.E.y)
    assert.ok(parts.E.x - parts.S.x >= 135)
    if (position === 'main') {
      assert.ok(parts.L2.y < parts.A.y && parts.A.y < parts.S.y)
      assert.equal(parts.A.rotation, 270)
      assert.ok(parts.A.x >= 34, 'the meter’s selection outline fits inside the left edge')
    } else {
      const lamp = parts[position === 'branch1' ? 'L1' : 'L2']
      assert.equal(parts.A.y, lamp.y)
      assert.ok(parts.A.x - lamp.x >= 135)
    }
    const { crowded, routes } = routeCircuit(graph.parts, graph.wires, parts.E.y + 65)
    assert.equal(crowded, false)
    assert.ok(routes.every(route => route.points.length === 2 && route.visible === route.full))
    const measured = graph.wires.find(([a, b]) => graph.currentLabels[[a, b].sort().join('|')] === 'I₁')
    assert.ok(measured?.includes('L1.b'))
    assert.deepEqual(Object.values(graph.currentLabels).sort(), ['I', 'I₁', 'I₂'])
    const without = applyEdits(graph, [{ op: 'disconnect', from: measured[0], to: measured[1] }])
    assert.deepEqual(Object.values(without.currentLabels).sort(), ['I', 'I₂'])
    const close = { op: 'set', id: 'S', closed: true }
    const on = inspectCircuit(applyEdits(graph, [close]))
    assert.deepEqual(on.findings, [])
    assert.equal(on.meters.get('A'), '正向偏转')
    for (const [lamp, branch] of [['L1', 'branch1'], ['L2', 'branch2']]) {
      const result = inspectCircuit(applyEdits(graph, [close, { op: 'set', id: lamp, closed: false }]))
      assert.equal(result.live.has(lamp), false)
      assert.ok(result.live.has(lamp === 'L1' ? 'L2' : 'L1'))
      assert.equal(result.meters.get('A'), position === branch ? '无电流' : '正向偏转')
    }
  })
}

test('the teaching instructions advertise a valid single-meter command and distinguish dial images from wiring', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 'middle-school-circuits', protocol: 1, instructions: '课程说明' }))
  const instructions = await loadTeachingSkill(new AbortController().signal)
  const block = instructions.match(/```circuit\n([^\n]*parallel_current_measurement[^\n]*)\n```/)
  assert.deepEqual(parseCircuitBlock(block[1]), command('branch1'))
  assert.match(instructions, /乙丙是表盘/)
  assert.throws(() => parseCircuitBlock(JSON.stringify(command('both'))), TypeError)
  assert.throws(() => parseCircuitBlock(JSON.stringify({ ...command('main'), meters: 3 })), TypeError)
})
