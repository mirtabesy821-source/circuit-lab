import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const sourceRoot = new URL('../src/', import.meta.url).href
const resolver = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(sourceRoot) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
})
const { quickExperiment } = await import('../src/features/experiment/quickExperiment.ts')
const { applyEdits } = await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { routeCircuit } = await import('../src/features/experiment/wireRoute.ts')
resolver.deregister()

const set = (id, closed) => ({ op: 'set', id, closed })
const adjust = (graph, value) => applyEdits(graph, [{ op: 'adjust', id: 'Rp', value }])

function closeSwitch(kind) {
  const { graphs, active } = quickExperiment(kind)
  const graph = graphs[active]
  assert.equal(graph.parts.find(p => p.id === 'S').closed, false)
  assert.equal(inspectCircuit(graph).live.size, 0)
  assert.ok(graph.title)
  assert.equal(graph.changes, undefined)
  const height = Math.max(310, ...graph.parts.map(p => p.y + 85))
  assert.equal(routeCircuit(graph.parts, graph.wires, height).crowded, false)
  return applyEdits(graph, [set('S', true)])
}

test('both lamps initially run at rated voltage, removing L1 only stops L2 in series', () => {
  for (const kind of ['series', 'parallel']) {
    const graph = closeSwitch(kind)
    const { metrics, findings } = inspectCircuit(graph)
    assert.deepEqual(findings, [])
    for (const id of ['L1', 'L2']) {
      assert.equal(metrics.get(id).operatingState, 'normal')
      assert.ok(Math.abs(metrics.get(id).voltage - 3) < 1e-6)
    }
    const removed = inspectCircuit(applyEdits(graph, [set('L1', false)]))
    assert.equal(removed.live.has('L2'), kind === 'parallel')
  }
})

test('the unlit branch can be repaired with one wire', () => {
  const graph = closeSwitch('fault')
  const { live, findings } = inspectCircuit(graph)
  assert.ok(live.has('L1') && !live.has('L2'))
  assert.deepEqual(findings.map(f => f.pin).sort(), ['Jright2.a', 'L2.b'])
  const fixed = inspectCircuit(applyEdits(graph, [
    set('S', false),
    { op: 'connect', from: 'L2.b', to: 'Jright2.a' },
    set('S', true),
  ]))
  assert.deepEqual(fixed.findings, [])
  assert.ok(fixed.live.has('L1') && fixed.live.has('L2'))
})

test('moving the slider left increases brightness from dim to normal', () => {
  const graph = closeSwitch('slider')
  const [right, middle, left] = [graph, adjust(graph, 50), adjust(graph, 0)]
    .map(g => inspectCircuit(g).metrics.get('L1'))
  assert.equal(right.operatingState, 'dim')
  assert.ok(right.brightness < middle.brightness && middle.brightness < left.brightness)
  assert.equal(left.operatingState, 'normal')
})

test('the voltmeter and ammeter readings yield 10 ohms at different slider positions', () => {
  const graph = closeSwitch('meter')
  for (const [g, volts] of [[graph, 1], [adjust(graph, 50), 1.5], [adjust(graph, 0), 3]]) {
    const { metrics, findings } = inspectCircuit(g)
    assert.deepEqual(findings, [])
    assert.ok(Math.abs(metrics.get('V').signedVoltage - volts) < 1e-6)
    assert.ok(Math.abs(volts / metrics.get('A').signedCurrent - 10) < 0.001)
  }
})

test('the standalone homepage ships five fresh templates and explains lamp removal before generic faults', () => {
  const html = readFileSync(new URL('../循图问电-动态助手.html', import.meta.url), 'utf8')
  const block = html.split('/* quick-lab-ui:start */')[1].split('/* quick-lab-ui:end */')[0]
  const lab = runInNewContext(block + ';firstLab', {
    a: React, N: inspectCircuit, structuredClone,
    xiaoluTerminalLayout: { settle: workspace => workspace },
    i8(id, workspace, expected, title) {
      assert.equal(id, null)
      assert.equal(expected, undefined)
      assert.equal(title, workspace.graphs[0].title)
      return workspace
    },
  })
  const home = renderToStaticMarkup(React.createElement(lab.QuickStart))
  assert.equal(home.match(/<button/g).length, 5)
  for (const kind of ['parallel', 'series', 'fault', 'slider', 'meter']) {
    const serialized = JSON.parse(JSON.stringify(quickExperiment(kind)))
    const initial = lab.start(kind)
    assert.deepEqual(initial, serialized)
    const show = graph => renderToStaticMarkup(React.createElement(lab.ExperimentGuide, {
      graph, kind, inspect: lab.inspect,
    }))
    assert.match(show(initial.graphs[0]), /点击开关 S/)
    const closed = applyEdits(initial.graphs[0], [set('S', true)])
    if (kind === 'series' || kind === 'parallel') {
      assert.match(show(closed), /点击 L1/)
      const removed = applyEdits(closed, [set('L1', false)])
      assert.match(show(removed), kind === 'series' ? /L2 熄灭/ : /L2 仍然亮/)
    } else if (kind === 'fault') {
      assert.match(show(closed), /L2 没亮/)
    } else if (kind === 'slider') {
      assert.match(show(closed), /点击变阻器 Rp/)
      assert.match(show(adjust(closed, 0)), /移回右端/)
    } else {
      assert.match(show(closed), /电压 1 V，电流 0.1 A/)
    }
    initial.graphs[0].parts.length = 0
    assert.deepEqual(lab.start(kind), serialized)
  }
})
