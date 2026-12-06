import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const html = readFileSync(new URL('../循图问电-动态助手.html', import.meta.url), 'utf8').replaceAll('\r\n', '\n')

function sliceBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker)
  assert.ok(start >= 0, `Missing marker: ${startMarker}`)
  const end = html.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `Missing end marker: ${endMarker}`)
  return html.slice(start, end)
}

test('rearFrame anchors body at feet pivot, scales arm from shoulder, clamps body shift, and returns fingertip', () => {
  const fn = sliceBetween('function rearFrame(', 'pointToward = ')
  assert.match(fn, /pivot\s*=\s*\[215,\s*398\]/)
  assert.match(fn, /clamp\(\(x\s*-\s*tipX\)\s*\*\s*turn,\s*-6,\s*6\)/)
  assert.match(fn, /clamp\(\(y\s*-\s*tipY\)\s*\*\s*turn,\s*-6,\s*6\)/)

  const translates = []
  const scales = []
  const ctx = {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    translate(tx, ty) { translates.push([tx, ty]) },
    rotate() {},
    scale(sx, sy) { scales.push([sx, sy]) },
    drawImage() {},
  }
  const actor = { offsetWidth: 209, dataset: {} }
  const canvas = { width: 0, height: 0 }
  const rear = { arm() {}, body: {} }
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi))
  const frameSource = sliceBetween('function frame(', 'function rotate(') + sliceBetween('function rotate(', 'function rearFrame(')
  const run = vm.runInNewContext(
    `${frameSource}\n${fn}\n({ rearFrame })`,
    {
      actor,
      canvas,
      ctx,
      rear,
      rearShoulder: [181, 194],
      rearGrip: [102, 184],
      location: [100, 200],
      devicePixelRatio: 1,
      clamp,
    }
  )

  // Target right at torso/lastCarryPoint: shift must stay clamped within +-6 units (~3px)
  const tip = run.rearFrame([181, 307], false, 1, 0.5)
  assert.equal(tip.length, 2)
  assert.ok(Number.isFinite(tip[0]) && Number.isFinite(tip[1]))
  // Body translate is the last translate before rotate(pivot) -> bounded <= 6 in both axes
  const bodyShift = translates.find(([tx, ty]) => Math.abs(tx) <= 6 && Math.abs(ty) <= 6 && (tx !== 0 || ty !== 0))
  assert.ok(bodyShift, 'Expected clamped small body shift')
  assert.ok(Math.abs(bodyShift[0]) <= 6 && Math.abs(bodyShift[1]) <= 6)
  // Arm scale is clamped within [0.48, 1.06]
  assert.ok(scales.some(([sx]) => sx >= 0.48 && sx <= 1.06))

  // Target right at nominal rearGrip: returned tip matches target closely
  const gripPoint = [100 + 102 * 0.5, 200 + 184 * 0.5]
  const exactTip = run.rearFrame(gripPoint, false, 1, 0)
  assert.ok(Math.abs(exactTip[0] - gripPoint[0]) < 0.01)
  assert.ok(Math.abs(exactTip[1] - gripPoint[1]) < 0.01)
})

test('turnToWork uses center-aligned source-over alpha blending and skips crossfade when blank or already rear', () => {
  const fn = sliceBetween('async function turnToWork(', 'held=true;traveling=true;')
  assert.doesNotMatch(fn, /destination-in/)
  assert.doesNotMatch(fn, /['"]lighter['"]/)
  assert.match(fn, /globalCompositeOperation\s*=\s*['"]source-over['"]/)
  assert.match(fn, /prevCenter/)
  assert.match(fn, /nextCenter/)
  assert.match(fn, /const tip\s*=\s*rearFrame\(/)
  assert.match(fn, /prop\.draw\(drawTip\)/)
  assert.match(fn, /hasPrevious\s*=\s*actor\.dataset\.puppet\s*===\s*'true'\s*&&\s*canvas\.width\s*>\s*0\s*&&\s*canvas\.height\s*>\s*0/)
  assert.match(fn, /alreadyRear\s*=\s*hasPrevious\s*&&\s*actor\.dataset\.orientation\s*===\s*'rear'/)
  assert.match(fn, /crossfade\s*=\s*hasPrevious\s*&&\s*!alreadyRear/)
})

test('wiring pickup transitions smoothly into walkTo without a 1-frame gaitFrame snap', () => {
  const pickupBlock = sliceBetween("await handMove(target(start),()=>readyHand(mirror),170,'pickup'", 'await walkTo(end,true);')
  assert.doesNotMatch(pickupBlock, /gaitFrame\s*\(/)
})

test('travel and walkTo return whether movement occurred', () => {
  const travelFn = sliceBetween('async function travel(', 'const cancelled = Symbol(')
  assert.match(travelFn, /if \(!location \|\| actor\.hidden \|\| reduced\.matches\) return false;/)
  assert.match(travelFn, /if \(distance < 2\) return false;/)
  assert.match(travelFn, /return true;\s*\}/)
  const walkToFn = sliceBetween('async function walkTo(', 'async function handMove(')
  assert.match(walkToFn, /const moved\s*=\s*await travel\(/)
  assert.match(walkToFn, /return moved;/)
})
