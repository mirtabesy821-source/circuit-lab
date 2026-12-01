import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readPrintedCircuit } from '../src/features/experiment/printedCircuitReader.ts'

function paper(width = 510, height = 310) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  function stroke(x, y, u, v, size = 3, color = 0) {
    const dx = u - x,
      dy = v - y,
      squared = dx * dx + dy * dy
    for (
      let py = Math.max(0, Math.floor(Math.min(y, v) - size));
      py <= Math.min(height - 1, Math.max(y, v) + size);
      py++
    ) {
      for (
        let px = Math.max(0, Math.floor(Math.min(x, u) - size));
        px <= Math.min(width - 1, Math.max(x, u) + size);
        px++
      ) {
        const t = squared ? Math.max(0, Math.min(1, ((px - x) * dx + (py - y) * dy) / squared)) : 0
        if (Math.hypot(px - x - t * dx, py - y - t * dy) <= size / 2)
          data.fill(color, (py * width + px) * 4, (py * width + px) * 4 + 3)
      }
    }
  }
  function circle(x, y, r) {
    for (let i = 0; i < 90; i++) {
      const a = (i * Math.PI) / 45,
        b = ((i + 1) * Math.PI) / 45
      stroke(x + r * Math.cos(a), y + r * Math.sin(a), x + r * Math.cos(b), y + r * Math.sin(b))
    }
  }
  return { width, height, data, stroke, circle }
}

function schematic(lamps) {
  const p = paper()
  const { stroke, circle } = p
  stroke(40, 70, 150, 70)
  stroke(150, 56, 150, 84)
  stroke(168, 49, 168, 91)
  stroke(168, 70, 237, 70)
  stroke(237, 48, 275, 70)
  circle(275, 70, 8)
  stroke(283, 70, 470, 70)
  stroke(40, 70, 40, 230)
  stroke(470, 70, 470, 230)
  let end = 40
  for (const x of lamps) {
    stroke(end, 230, x - 22, 230)
    circle(x, 230, 22)
    stroke(x - 12, 218, x + 12, 242)
    stroke(x - 12, 242, x + 12, 218)
    end = x + 22
  }
  stroke(end, 230, 470, 230)
  return p
}

const groups = (result) => result.diagrams[0].nets.map((net) => [...net].sort().join(' ')).sort()

test('follows the wires of one- and two-lamp drawings and a physically added shunt', () => {
  const one = readPrintedCircuit(schematic([250]))
  assert.ok(one)
  assert.deepEqual(groups(one), ['E.a S.b', 'E.b L1.a', 'L1.b S.a'])
  const p = schematic([125, 335])
  const series = readPrintedCircuit(p)
  assert.ok(series)
  assert.deepEqual(groups(series), ['E.a S.b', 'E.b L1.a', 'L1.b L2.a', 'L2.b S.a'])
  p.stroke(40, 155, 235, 155)
  p.stroke(235, 155, 235, 230)
  const shunted = readPrintedCircuit(p)
  assert.ok(shunted)
  assert.deepEqual(groups(shunted), ['E.a S.b', 'E.b L1.a L1.b L2.a', 'L2.b S.a'])
  assert.equal(shunted.drawing.edits.find((e) => e.id === 'E').flipped, true)
  assert.equal(shunted.drawing.edits.find((e) => e.id === 'S').flipped, true)
  const mirrored = paper()
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      const from = (y * p.width + x) * 4
      const to = (y * p.width + p.width - 1 - x) * 4
      mirrored.data.set(p.data.subarray(from, from + 4), to)
    }
  }
  const flipped = readPrintedCircuit(mirrored)
  assert.ok(flipped)
  assert.deepEqual(flipped.diagrams[0].rows, [
    ['S', 'E'],
    ['L1', 'L2'],
  ])
  assert.deepEqual(groups(flipped), ['E.a S.b', 'E.b L1.b L2.a L2.b', 'L1.a S.a'])
  assert.equal(Boolean(flipped.drawing.edits.find((e) => e.id === 'E').flipped), false)
})

test('declines blanks, damaged leads, unknown symbols, and multiple schematics', () => {
  assert.equal(readPrintedCircuit(paper()), undefined)
  const cut = schematic([125, 335])
  cut.stroke(280, 230, 302, 230, 12, 255)
  assert.equal(readPrintedCircuit(cut), undefined)
  const resistor = schematic([125, 335])
  resistor.stroke(190, 230, 273, 230, 10, 255)
  resistor.stroke(180, 230, 195, 230)
  resistor.stroke(268, 230, 290, 230)
  resistor.stroke(195, 213, 268, 213)
  resistor.stroke(195, 247, 268, 247)
  resistor.stroke(195, 213, 195, 247)
  resistor.stroke(268, 213, 268, 247)
  assert.equal(readPrintedCircuit(resistor), undefined)
  const attached = schematic([125, 335])
  attached.stroke(206, 230, 226, 196)
  assert.equal(readPrintedCircuit(attached), undefined)
  const colored = schematic([125, 335])
  for (let y = 165; y < 230; y++) {
    const index = (y * colored.width + 210) * 4
    colored.data.set([255, 0, 0, 255], index)
  }
  assert.equal(readPrintedCircuit(colored), undefined)
  const meter = schematic([250])
  meter.stroke(238, 218, 262, 242, 5, 255)
  meter.stroke(238, 242, 262, 218)
  assert.equal(readPrintedCircuit(meter), undefined)
  const two = paper(510, 620),
    first = schematic([125]),
    second = schematic([335])
  two.data.set(first.data)
  two.data.set(second.data, first.data.length)
  assert.equal(readPrintedCircuit(two), undefined)
})
