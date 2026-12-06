import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const html = readFileSync(new URL('../循图问电-动态助手.html', import.meta.url), 'utf8').replaceAll('\r\n', '\n')

function sliceBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker)
  assert.ok(start >= 0, `Missing marker: ${startMarker}`)
  const end = html.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `Missing end marker: ${endMarker}`)
  return html.slice(start, end)
}

test('turnToWork uses source-over alpha blending and skips crossfade when canvas is blank or already rear', () => {
  const fn = sliceBetween('async function turnToWork(', 'held=true;traveling=true;')
  assert.doesNotMatch(fn, /destination-in/)
  assert.doesNotMatch(fn, /['"]lighter['"]/)
  assert.match(fn, /globalCompositeOperation\s*=\s*['"]source-over['"]/)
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
