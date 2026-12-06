import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const resolver = registerHooks({
  resolve(id, context, next) {
    return next(id.startsWith('.') && id.endsWith('.js') ? id.slice(0, -3) + '.ts' : id, context)
  },
})
const { centeredFrame, drawingBounds } = await import('../src/features/experiment/canvasFrame.ts')
resolver.deregister()

const caption = (x, y) => ({ title: '路端电压 V₃', description: '路端电压 V₃', withState: false, x, y, fontSize: 14, maxWidth: 78, textbook: false })

test('bounds include the visible captions of the active drawing and every outer wire', () => {
  const parts = [{ id: 'V3', kind: 'voltmeter', name: 'V3', x: 220, y: 150, rotation: 270, closed: true }]
  const labels = new Map([['V3', { schematic: caption(278, 25), physical: caption(645, 158) }]])
  const paths = [[{ x: 50, y: 150 }, { x: 50, y: 317 }, { x: 410, y: 317 }, { x: 410, y: 140 }]]
  const schematic = drawingBounds(parts, labels, paths, 'schematic')
  assert.ok(schematic.left <= 50 && schematic.right >= 410 && schematic.bottom >= 317)
  assert.ok(schematic.top <= 25 - 8)
  assert.ok(schematic.right < 600)
  const physical = drawingBounds(parts, labels, paths, 'physical')
  assert.ok(physical.right >= 665)
  assert.ok(physical.left <= 50 && physical.bottom >= 317)
  assert.equal(drawingBounds([], new Map(), [], 'schematic'), undefined)
})

function checkCenter(bounds, stage) {
  const frame = centeredFrame(bounds, stage)
  assert.ok(frame.scale > 0)
  const margins = [
    (bounds.left - frame.x) * frame.scale,
    stage.width - (bounds.right - frame.x) * frame.scale,
    (bounds.top - frame.y) * frame.scale,
    stage.height - (bounds.bottom - frame.y) * frame.scale,
  ]
  assert.ok(Math.abs(margins[0] - margins[1]) <= 2, 'left/right margins ' + margins.slice(0, 2))
  assert.ok(Math.abs(margins[2] - margins[3]) <= 2, 'top/bottom margins ' + margins.slice(2))
  assert.ok(Math.min(...margins) >= 0, 'clipped visible content ' + margins)
  return frame
}

test('the circuit stays centered inside wide and narrow stages regardless of its board coordinates', () => {
  const original = { left: 85, right: 485, top: 120, bottom: 600 }
  const moved = { left: 785, right: 1185, top: 420, bottom: 900 }
  for (const stage of [{ width: 1203, height: 910 }, { width: 380, height: 550 }, { width: 760, height: 275 }]) {
    const first = checkCenter(original, stage)
    const second = checkCenter(moved, stage)
    assert.equal(first.scale, second.scale)
    assert.ok(Math.abs(second.x - first.x - 700) <= 1)
    assert.ok(Math.abs(second.y - first.y - 300) <= 1)
  }
})
