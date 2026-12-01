import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findNoteSpace, positionFaultNote } from '../src/features/experiment/faultNoteLayout.ts'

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

const origin = { x: 0, y: 0 }
for (const [name, origins] of [
  ['single', [origin]],
  ['side by side', [origin, { x: 160, y: 0 }]],
  ['stacked', [origin, { x: 0, y: 110 }]],
]) {
  test(`the ${name} view places its note and leader using the displayed wire coordinates`, () => {
    const rect = (left, top, width, height) => ({
      ...box(left, top, left + width, top + height),
      width,
      height,
    })
    const element = (bounds) => ({ getBoundingClientRect: () => bounds })
    const frame = rect(45, 68, 530, 400)
    const surface = {
      ...element(rect(25, 60, 570, 410)),
      clientLeft: 0,
      clientTop: 0,
      clientWidth: 570,
      style: {},
    }
    const size = { width: 136, height: 50 }
    const card = { ...element(rect(0, 0, size.width, size.height)), style: {} }
    // The displayed scene includes a cropped viewBox origin and letterboxing.
    const scale = 1.6,
      tx = 40,
      ty = 26
    const matrix = { a: scale, b: 0, c: 0, d: scale, e: frame.left + tx, f: frame.top + ty }
    const active = origins.at(-1)
    const center = { x: tx + scale * (active.x + 59), y: ty + scale * (active.y + 35) }
    const marker = element(rect(frame.left + center.x - 8, frame.top + center.y - 8, 16, 16))
    const scene = {
      ...element(frame),
      getScreenCTM: () => matrix,
      querySelectorAll: () => [marker],
    }
    const leader = {
      setAttribute(name, value) {
        this[name] = Number(value)
      },
    }
    const routes = [
      {
        points: [
          { x: 0, y: 24 },
          { x: 120, y: 24 },
          { x: 120, y: 64 },
          { x: 0, y: 64 },
        ],
      },
    ]
    positionFaultNote(
      scene,
      card,
      marker,
      leader,
      routes,
      origins,
      {
        ...element(frame),
        clientLeft: 0,
        clientTop: 0,
        clientWidth: 530,
        clientHeight: 400,
        scrollLeft: 0,
        scrollTop: 0,
      },
      surface
    )

    const wires = origins.flatMap(({ x, y }) => {
      const left = tx + scale * x,
        right = left + scale * 120
      const top = ty + scale * (y + 24),
        bottom = ty + scale * (y + 64)
      return [
        box(left - 2, top - 2, right + 2, top + 2),
        box(right - 2, top - 2, right + 2, bottom + 2),
        box(left - 2, bottom - 2, right + 2, bottom + 2),
      ]
    })
    const badge = box(center.x - 8, center.y - 8, center.x + 8, center.y + 8)
    const topPad = parseFloat(surface.style.paddingTop)
    const offsetX = 20,
      offsetY = 8 + topPad
    const space = {
      left: parseFloat(card.style.left) - offsetX,
      top: parseFloat(card.style.top) - offsetY,
    }
    verify(space, size, [...wires, badge])
    assert.ok(parseFloat(card.style.left) >= 0 && parseFloat(card.style.left) + size.width <= 570)
    assert.ok(
      Math.abs(Math.hypot(leader.x1 - offsetX - center.x, leader.y1 - offsetY - center.y) - 8) <
        1e-8
    )
    assert.equal(
      leader.x2,
      offsetX + Math.max(space.left, Math.min(center.x, space.left + size.width))
    )
    assert.equal(
      leader.y2,
      offsetY + Math.max(space.top, Math.min(center.y, space.top + size.height))
    )
  })
}

test('opening a note below the zoomed viewport reveals the note and its marker', () => {
  const element = (left, top, width, height) => ({
    getBoundingClientRect: () => ({ ...box(left, top, left + width, top + height), width, height }),
  })
  const marker = element(204, 296, 18, 18)
  const scene = {
    ...element(0, 0, 420, 650),
    getScreenCTM: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    querySelectorAll: () => [marker, element(0, 0, 420, 452)],
  }
  const surface = {
    ...element(0, 0, 420, 650),
    clientLeft: 0,
    clientTop: 0,
    clientWidth: 420,
    style: {},
  }
  const card = { ...element(0, 0, 176, 55), style: {} }
  const viewport = {
    ...element(0, 0, 420, 399),
    clientLeft: 0,
    clientTop: 0,
    clientWidth: 420,
    clientHeight: 399,
    scrollTop: 0,
    scrollLeft: 0,
  }
  const leader = { setAttribute() {} }
  positionFaultNote(scene, card, marker, leader, [], [origin], viewport, surface, false)
  assert.equal(viewport.scrollTop, 0)
  assert.ok(parseFloat(card.style.top) > viewport.clientHeight)

  positionFaultNote(scene, card, marker, leader, [], [origin], viewport, surface)
  const y = parseFloat(card.style.top) - viewport.scrollTop
  assert.ok(viewport.scrollTop > 0 && y >= 0 && y + 55 <= viewport.clientHeight)
  assert.ok(296 >= viewport.scrollTop && 314 <= viewport.scrollTop + viewport.clientHeight)
})
