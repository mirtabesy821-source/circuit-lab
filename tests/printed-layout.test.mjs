import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { meteredRheostatPaper, paper } from './fixtures/printed-paper.mjs'

const resolver = registerHooks({
  resolve(id, context, next) {
    return next(id.startsWith('.') && id.endsWith('.js') ? id.slice(0, -3) + '.ts' : id, context)
  },
})
const { printedLayout } = await import('../src/features/experiment/printedLayout.ts')
const { printedOpenBlades } = await import('../src/features/experiment/printedSwitches.ts')
const { printedCells } = await import('../src/features/experiment/printedCells.ts')
const { printedResistors } = await import('../src/features/experiment/printedRheostats.ts')
const { composeTerminals } = await import('../src/features/experiment/terminalCircuit.ts')
const { drawingNets } = await import('../src/features/experiment/uploadedCircuits.ts')
resolver.deregister()

test('offset crop preserves the actual rail elevations and the centers of series and shunt meters', () => {
  const photo = meteredRheostatPaper()
  // An unrelated line outside the selected drawing must never become a rail.
  photo.stroke(10, 15, 465, 15)
  const result = printedLayout(photo, [230, 95, 920, 925])
  const close = (actual, px, dim) => Math.abs(actual * dim / 1000 - px) < 3
  assert.equal(result.pageAspect, 480 / 280)
  for (const [x, y, axis] of [[274, 43, 'horizontal'], [414, 76, 'vertical'], [414, 180, 'vertical'], [199, 143, 'vertical']]) {
    assert.ok(result.meters.some(m => close(m.x, x, 480) && close(m.y, y, 280) && m.axis === axis))
  }
  assert.equal(result.meters.length, 4)
  assert.ok(result.horizontal.some(s => close(s.at, 116, 280) && close(s.from, 360, 480) && close(s.to, 414, 480)))
  assert.ok(result.horizontal.some(s => close(s.at, 243, 280) && close(s.from, 130, 480) && close(s.to, 414, 480)))
  assert.ok(result.horizontal.every(s => !close(s.at, 15, 280)))
})

test('empty paper and text-only strokes provide no circuit evidence', () => {
  const photo = paper(200, 140)
  assert.equal(printedLayout(photo, [0, 0, 1000, 1000]), undefined)
  for (let y = 15; y < 120; y += 17) photo.stroke(17, y, 168, y, 2)
  assert.equal(printedLayout(photo, [0, 0, 1000, 1000]), undefined)
})

test('a clipped drawing follows continuous leads to the first outside rail and ignores disconnected ink', () => {
  const page = meteredRheostatPaper()
  page.stroke(120, 252, 428, 252, 2)
  const region = [230, 95, 920, 820]
  const verified = printedLayout(page, region)
  const y = px => px * 1000 / page.height
  assert.ok(verified.horizontal.some(s => Math.abs(s.at - y(243)) < 7 && s.to - s.from > 550))
  assert.ok(!verified.horizontal.some(s => Math.abs(s.at - y(252)) < 7))
  const stem = verified.vertical.find(s => Math.abs(s.at - 199 * 1000 / page.width) < 5 && s.from > y(150))
  assert.ok(stem && stem.to >= y(242))
  for (let row = 233; row <= 238; row++) {
    page.data.fill(255, row * page.width * 4, (row + 1) * page.width * 4)
  }
  const isolated = printedLayout(page, region)
  assert.ok(isolated.horizontal.every(s => s.at < y(240)))
})

test('a conductor cut at the top, left or right edge is traced in the same way', () => {
  const original = meteredRheostatPaper()
  for (const [swap, reverse] of [[false, true], [true, false], [true, true]]) {
    const width = swap ? original.height : original.width
    const height = swap ? original.width : original.height
    const data = new Uint8ClampedArray(4 * width * height)
    for (let y = 0; y < original.height; y++) {
      const v = reverse ? original.height - y - 1 : y
      for (let x = 0; x < original.width; x++) {
        const from = (y * original.width + x) * 4
        data.set(original.data.subarray(from, from + 4), 4 * (swap ? x * width + v : v * width + x))
      }
    }
    const [lo, hi] = reverse ? [180, 905] : [95, 820]
    const region = swap ? [lo, 230, hi, 920] : [230, lo, 920, hi]
    const layout = printedLayout({ width, height, data }, region)
    const rail = (reverse ? original.height - 244 : 243) * 1000 / original.height
    assert.ok((swap ? layout.vertical : layout.horizontal).some(s => Math.abs(s.at - rail) < 7 && s.to - s.from > 550))
  }
})

test('a thick resistor outline separates three leads and a dangling socket never joins the slider bus', () => {
  for (const vertical of [false, true]) {
    for (const strokeWidth of [3, 5]) {
      for (const connected of [false, true]) {
        const photo = paper(192, 192)
        const draw = (x, y, u, v) => vertical ? photo.stroke(x, y, u, v, strokeWidth) : photo.stroke(y, x, v, u, strokeWidth)
        draw(88, 62, 106, 62); draw(106, 62, 106, 118); draw(106, 118, 88, 118); draw(88, 118, 88, 62)
        draw(97, 25, 97, 62); draw(54, 25, 97, 25)
        draw(52, 89, 88, 89); draw(52, 89, 52, 168); draw(52, 168, 153, 168)
        draw(97, 118, 97, connected ? 168 : 137)
        const area = { x: 0, y: 0, width: photo.width, height: photo.height }
        const result = printedResistors(photo, [area], []).rheostats[0]
        const side = vertical ? 'bottom' : 'right'
        assert.ok(result, JSON.stringify({vertical, strokeWidth, connected}))
        assert.equal(result.ends[vertical ? 'top' : 'left'], 'wired')
        assert.equal(result.ends[side], connected ? 'wired' : 'open')
        assert.deepEqual(result.wiperTies, connected ? [side] : [])
      }
    }
  }
})

test('a free slider lead joins the common return and a named test point preserves the printed rails', () => {
  const page = meteredRheostatPaper()
  // Separate the lower fixed end from the bus and extend only the slider's outside wire.
  for (let y = 196; y < 241; y++) {
    for (let x = 320; x <= 366; x++) page.data.fill(255, (y * page.width + x) * 4, (y * page.width + x + 1) * 4)
  }
  page.stroke(328, 180, 328, 243, 2)
  const region = [230, 95, 920, 925]
  const image = printedLayout(page, region), cells = printedCells(page)
  const symbols = printedResistors(page, [{ x: 0, y: 0, width: page.width, height: page.height }], cells)
  image.anchors = [...cells.map(p => ({ ...p, kind: 'cell' })), ...printedOpenBlades(page).map(p => ({ ...p, kind: 'switch' })),
    ...symbols.fixed.map(p => ({ ...p, kind: 'resistor' })), ...symbols.rheostats.map(p => ({ ...p, kind: 'rheostat' }))]
  const components = [
    ['A', 'ammeter', 0, 2], ['S', 'switch', 1, 0], ['Rx', 'resistor', 1, 3], ['U1', 'voltmeter', 1, 4],
    ['E', 'cell', 2, 0], ['U3', 'voltmeter', 2, 1], ['R', 'rheostat', 3, 3], ['U2', 'voltmeter', 3, 4],
  ].map(([id, kind, row, col]) => ({ id, kind, row, col, ...(id !== 'A' && { rotation: 270, flipped: true }) }))
  const nets = [['S.a', 'U3.a', 'A.a'], ['A.b', 'Rx.a', 'U1.a'], ['Rx.b', 'R.a', 'U1.b', 'U2.a'],
    ['E.b', 'U3.b', 'R.c', 'U2.b'], ['S.b', 'E.a']]
  const graph = composeTerminals({ components, nets, testPoints: [{ label: 'X', pin: 'R.c' }] }, 'test', image)
  const byId = new Map(graph.parts.map(p => [p.id, p]))
  const junctions = graph.parts.filter(p => p.kind === 'junction')
  assert.ok(junctions.some(p => p.nodeLabel === 'X'))
  const bottom = Math.max(...junctions.map(p => p.y))
  const bottomRail = junctions.filter(p => p.y === bottom)
  assert.ok(bottomRail.length >= 4)
  assert.ok(bottomRail.some(p => p.x < byId.get('R').x && p.x > byId.get('U3').x))
  assert.ok(junctions.filter(p => p.y === byId.get('A').y).length >= 3)
  assert.ok(!graph.wires.flat().includes('R.b'))
  const normalized = groups => groups.map(pins => [...pins].sort().join('|')).sort()
  assert.deepEqual(normalized(drawingNets(graph)), normalized(nets))
})

test('a solid switch hinge with a short blade is distinguished from a meter on a parallel rail', () => {
  for (const vertical of [false, true]) {
    const img = paper(200, 200)
    const pt = (along, across) => vertical ? [across, along] : [along, across]
    const trace = (u, v, x, y, size = 2) => img.stroke(...pt(u, v), ...pt(x, y), size)
    trace(15, 125, 58, 125)
    trace(58, 125, 58, 125, 8)
    trace(58, 125, 86, 109)
    trace(98, 125, 162, 125)
    trace(15, 55, 65, 55)
    img.circle(...pt(83, 55), 18)
    trace(78, 50, 83, 61)
    trace(83, 61, 88, 50)
    trace(101, 55, 162, 55)
    const marks = printedOpenBlades(img)
    assert.equal(marks.length, 1)
    assert.equal(marks[0].hinge, vertical ? 'top' : 'left')
    assert.equal(marks[0].bladeBelow, false)
  }
})

test('hollow switch hinges retain their four printed directions beside a round meter', () => {
  for (const vertical of [false, true]) {
    for (const forward of [false, true]) {
      for (const side of [-1, 1]) {
        const photo = paper(180, 180)
        const point = (u, v) => vertical ? [v, u] : [u, v]
        const hinge = forward ? 52 : 87, fixed = forward ? 87 : 52
        photo.stroke(...point(forward ? 15 : 125, 60), ...point(hinge + (forward ? -4 : 4), 60), 2)
        photo.circle(...point(hinge, 60), 4)
        photo.stroke(...point(hinge + (forward ? 3 : -3), 60 + 3 * side), ...point(fixed, 60 + 20 * side), 2)
        photo.stroke(...point(fixed, 60), ...point(forward ? 125 : 15, 60), 2)
        photo.stroke(...point(20, 135), ...point(56, 135), 2)
        photo.circle(...point(75, 135), 19)
        photo.stroke(...point(69, 130), ...point(75, 142), 2)
        photo.stroke(...point(75, 142), ...point(81, 130), 2)
        photo.stroke(...point(94, 135), ...point(130, 135), 2)
        const marks = printedOpenBlades(photo)
        assert.equal(marks.length, 1)
        assert.equal(marks[0].hinge, vertical ? (forward ? 'top' : 'bottom') : (forward ? 'left' : 'right'))
        assert.equal(marks[0].bladeBelow, side > 0)
      }
    }
  }
})
