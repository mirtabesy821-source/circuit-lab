import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const resolver = registerHooks({
  resolve(id, context, next) {
    return next(id.startsWith('.') && id.endsWith('.js') ? id.slice(0, -3) + '.ts' : id, context)
  },
})
const { schematicWiperJoins } = await import('../src/features/experiment/wiperDisplay.ts')
const { pairKey } = await import('../src/features/experiment/editorGraph.ts')
resolver.deregister()

function layout(vertical = true, flipped = true, contact = 'c', anchor = 0) {
  const onPaper = (x, y) => {
    const along = flipped ? -x : x
    return vertical ? { x: 200 + y, y: 160 - along } : { x: 200 + along, y: 160 + y }
  }
  const terminal = onPaper(contact === 'c' ? -38 : 38, -42)
  const bend = onPaper(anchor, -42), outer = onPaper(anchor, -86)
  const parts = [{ id: 'Rp', kind: 'rheostat', flipped, rotation: vertical ? 270 : undefined, ...onPaper(0, 0) },
    { id: 'J', kind: 'junction', ...bend }, { id: 'T', kind: 'junction', ...outer }]
  const wires = [['Rp.' + contact, 'J.a'], ['T.a', 'J.a']]
  const routes = [{ points: [terminal, bend] }, { points: [outer, bend] }]
  return { parts, wires, routes, onPaper }
}

test('single-contact sliders on either axis attach to the outward elbow at its measured position', () => {
  for (const vertical of [false, true]) for (const flipped of [false, true]) for (const contact of ['c', 'd']) {
    const { parts, wires, routes } = layout(vertical, flipped, contact, 7)
    const original = structuredClone({ parts, wires, routes })
    for (const setting of [0, 50, 100]) {
      const joined = schematicWiperJoins([{ ...parts[0], setting }, ...parts.slice(1)], wires, routes)
      assert.deepEqual([...joined.anchors], [['Rp', 7]])
      assert.deepEqual([...joined.folded], [0])
    }
    assert.deepEqual({ parts, wires, routes }, original)
  }
})

test('labeled points, real branches and ordinary slider connections preserve their visible leads', () => {
  const { parts, wires, routes, onPaper } = layout()
  const visible = (ps, ws, rs, labels) => assert.equal(schematicWiperJoins(ps, ws, rs, labels).folded.size, 0)
  visible(parts, wires, routes, { [pairKey(...wires[0])]: 'I' })
  visible([parts[0], { ...parts[1], nodeLabel: 'X' }, parts[2]], wires, routes)
  const extraRoute = { points: [onPaper(38, -42), onPaper(38, -86)] }
  visible(parts, [...wires, ['Rp.d', 'K.a']], [...routes, extraRoute])
  visible(parts, [...wires, ['J.a', 'K.a']], [...routes, extraRoute])
  visible(parts, wires, [{ points: [routes[0].points[0], onPaper(-24, -60), routes[0].points[1]] }, routes[1]])
  visible(parts, wires, [routes[0], { points: [onPaper(0, -14), routes[1].points[1]] }])
})
