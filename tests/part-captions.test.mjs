import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const resolver = registerHooks({
  resolve(id, context, next) {
    if (
      context.parentURL?.includes('/features/experiment/') &&
      id.startsWith('./') &&
      id.endsWith('.js')
    ) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
})
const { newPiece } = await import('../src/features/experiment/editorGraph.ts')
const { captionBounds, captionText } = await import('../src/features/experiment/partCaption.ts')
const { routeCircuit } = await import('../src/features/experiment/wireRoute.ts')
resolver.deregister()

test('adjacent lamp and ammeter captions keep their states and a clear gap in both views', () => {
  const parts = [
    newPiece('lamp', 'L1', { x: 190, y: 85 }),
    newPiece('ammeter', 'A1', { x: 270, y: 85 }),
  ]
  const { labels, routes } = routeCircuit(parts, [['L1.b', 'A1.a']], 290)
  for (const drawing of ['physical', 'schematic']) {
    const left = labels.get('L1')[drawing],
      right = labels.get('A1')[drawing]
    const lamp = captionText(left, '灭'),
      meter = captionText(right, '反向偏转')
    assert.ok(left.x + lamp.width / 2 + 5 < right.x - meter.width / 2)
    if (drawing === 'physical') {
      assert.match(lamp.text, /L₁.*灭/)
      assert.match(meter.text, /A₁.*反向偏转/)
    } else {
      assert.equal(lamp.text, 'L₁')
      assert.equal(meter.text, 'A₁')
    }
  }
  assert.equal(routes[0].points.length, 2)
})

test('the router avoids the same label rectangles used for clipped parts at the canvas edge', () => {
  const parts = [
    newPiece('lamp', 'Light_with_an_unusually_long_identifier', { x: 48, y: 80 }),
    newPiece('junction', 'start', { x: 102, y: 95 }),
    newPiece('junction', 'end', { x: 102, y: 155 }),
  ]
  const { labels, routes, crowded } = routeCircuit(parts, [['start.a', 'end.a']], 220)
  assert.equal(crowded, false)
  const { physical, schematic } = labels.get(parts[0].id)
  assert.match(captionText(physical, '已取下').text, /…$/)
  for (const bounds of [captionBounds(physical), captionBounds(schematic)]) {
    assert.ok(bounds.left >= 0)
    for (let i = 1; i < routes[0].points.length; i++) {
      const [p, q] = routes[0].points.slice(i - 1, i + 1)
      assert.ok(
        Math.max(p.x, q.x) <= bounds.left ||
          Math.min(p.x, q.x) >= bounds.right ||
          Math.max(p.y, q.y) <= bounds.top ||
          Math.min(p.y, q.y) >= bounds.bottom
      )
    }
  }
})

test('a reversed part keeps terminal identity after rotation and retains its caption', () => {
  const battery = { ...newPiece('cell', 'E', { x: 220, y: 85 }), flipped: true }
  const meter = { ...newPiece('ammeter', 'A', { x: 80, y: 170 }), flipped: true, rotation: 270 }
  const { pins, labels } = routeCircuit([battery, meter], [], 280)
  assert.deepEqual(pins.get('E.a'), { x: 258, y: 85 })
  assert.deepEqual(pins.get('E.b'), { x: 182, y: 85 })
  assert.deepEqual(pins.get('A.a'), { x: 80, y: 132 })
  assert.deepEqual(pins.get('A.b'), { x: 80, y: 208 })
  assert.match(captionText(labels.get('A').physical, '正向偏转').text, /正向偏转/)
})
