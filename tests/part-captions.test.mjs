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
const { formatPinShort, formatPinFriendly, resolveWireEndpointLabels } = await import('../src/features/experiment/pinLabels.ts')
resolver.deregister()

test('model-generated part IDs have consistent classroom labels without changing terminal IDs', () => {
  const parts = [
    newPiece('cell', 'cell1', { x: 100, y: 80 }),
    newPiece('switch', 'switch1', { x: 300, y: 80 }),
    ...['lamp1', 'lamp2', 'lamp3'].map((id, i) => newPiece('lamp', id, { x: 100 + 140 * i, y: 210 })),
  ]
  const wire = ['lamp1.b', 'lamp2.a']
  const { labels, pins } = routeCircuit(parts, [wire], 320)
  assert.equal(labels.get('cell1').schematic.title, 'E₁')
  assert.equal(labels.get('cell1').physical.title, '电池')
  assert.deepEqual(parts.slice(2).map(p => labels.get(p.id).schematic.title), ['L₁', 'L₂', 'L₃'])
  assert.equal(labels.get('switch1').schematic.title, 'S₁')
  assert.equal(formatPinShort('cell1.a', parts), 'E1+')
  assert.equal(formatPinShort('switch1.a', parts), 'S1左')
  assert.deepEqual(resolveWireEndpointLabels(...wire, parts, [wire]), ['L1右', 'L2左'])
  assert.match(formatPinFriendly('lamp3.b', parts), /L3/)
  assert.doesNotMatch(formatPinFriendly('lamp3.b', parts), /lamp3/)
  assert.ok(pins.has('lamp1.a') && !pins.has('L1.a'))
})

test('explicit drawing symbols take priority when a generic model ID would duplicate a label', () => {
  const parts = ['lamp1', 'lamp2', 'L1', 'K'].map((id, i) => newPiece(i === 3 ? 'switch' : 'lamp', id, { x: 80 + i * 120, y: 100 }))
  for (const order of [parts, [...parts].reverse()]) {
    const { labels } = routeCircuit(order, [], 260)
    assert.equal(labels.get('L1').schematic.title, 'L₁')
    assert.equal(labels.get('K').schematic.title, 'K')
    assert.equal(labels.get('lamp2').schematic.title, 'L₂')
    assert.equal(labels.get('lamp1').schematic.title, 'L₃')
    assert.equal(formatPinShort('lamp1.a', order), 'L3左')
  }
})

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
