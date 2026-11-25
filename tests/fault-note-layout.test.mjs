import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findNoteSpace } from '../src/features/experiment/faultNoteLayout.ts'

const box = (left, top, right, bottom) => ({ left, top, right, bottom })
const area = box(0, 0, 400, 300)
const anchor = { x: 195, y: 68 }
const badge = box(186, 59, 204, 77)
const loop = [
  box(35, 44, 365, 46),
  box(35, 44, 37, 264),
  box(363, 44, 365, 264),
  box(35, 262, 365, 264),
]
function verify(space, size, obstacles) {
  const { left, top } = space
  for (const b of obstacles)
    assert.ok(
      left + size.width <= b.left - 6.99 ||
        left >= b.right + 6.99 ||
        top + size.height <= b.top - 6.99 ||
        top >= b.bottom + 6.99,
      'card intersects a wire, part or badge'
    )
}
test('a note fits inside the empty part of a loop beside its marker', () => {
  const blocks = [...loop, badge, box(35, 86, 81, 120), box(275, 141, 355, 191)]
  const size = { width: 150, height: 48 }
  const p = findNoteSpace(anchor, size, area, blocks, area)
  verify(p, size, blocks)
  assert.ok(p.top >= 46 && p.top + size.height < 263 && p.left > 37 && p.left + size.width < 363)
  assert.ok(p.top - anchor.y <= 20)
})
test('a taller explanation avoids a second marker and its component label', () => {
  const blocks = [...loop, badge, box(93, 140, 260, 165), box(250, 177, 272, 197)]
  const small = { width: 180, height: 44 },
    long = { width: 180, height: 150 }
  const initial = findNoteSpace(anchor, small, area, blocks, area)
  const expanded = findNoteSpace(anchor, long, area, blocks, area)
  verify(initial, small, blocks)
  verify(expanded, long, blocks)
  assert.notDeepEqual(initial, expanded)
})
test('when the interior is full, a top-edge marker gets space above its own row', () => {
  const size = { width: 170, height: 75 },
    blocks = [area]
  const p = findNoteSpace({ x: 150, y: 12 }, size, area, blocks, area)
  verify(p, size, blocks)
  assert.ok(p.top + size.height <= area.top)
})
