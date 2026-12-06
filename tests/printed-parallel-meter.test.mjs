import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { optionRegions, printedOptions } from './fixtures/printed-options.mjs'
import { paper } from './fixtures/printed-paper.mjs'

const resolver = registerHooks({
  resolve(id, context, next) {
    return next(id.startsWith('.') && id.endsWith('.js') ? id.slice(0, -3) + '.ts' : id, context)
  },
})
const { printedParallelMeter } = await import('../src/features/experiment/printedParallelMeter.ts')
const { UploadedCircuits } = await import('../src/features/experiment/uploadedCircuits.ts')
resolver.deregister()

test('a horizontal pair can connect independently across the left and right rails', () => {
  const photo = paper(220, 175), { stroke, circle } = photo
  stroke(40, 45, 40, 129, 2)
  stroke(175, 45, 175, 129, 2)
  stroke(40, 45, 91, 45, 2)
  stroke(91, 34, 91, 56, 2)
  stroke(97, 39, 97, 51, 2)
  stroke(97, 45, 175, 45, 2)
  stroke(40, 129, 101, 129, 2)
  circle(113, 129, 12)
  stroke(108, 124, 113, 134, 2)
  stroke(113, 134, 118, 124, 2)
  stroke(125, 129, 175, 129, 2)
  assert.deepEqual(printedParallelMeter(photo, [0, 0, 1000, 1000]), {
    axis: 'horizontal', rails: ['left', 'right'], positiveSide: 'left', meterPosition: 'below',
  })
})

test('only the printed option with the voltmeter and cell across the same rails supplies that evidence', () => {
  const photo = printedOptions()
  const evidence = printedParallelMeter(photo, optionRegions.D)
  assert.deepEqual(evidence, {
    axis: 'vertical', rails: ['top', 'bottom'], positiveSide: 'top', meterPosition: 'right',
  })
  for (const option of ['A', 'B', 'C']) {
    assert.equal(printedParallelMeter(photo, optionRegions[option]), undefined, option)
  }
})

// Erase only the wire segment, using adjacent paper from the same row.
function interruptLead({ data, width }, x, top, bottom) {
  for (let y = top; y <= bottom; y++) {
    const dest = (y * width + x - 2) * 4
    const sample = dest + 7 * 4
    data.copyWithin(dest, sample, sample + 5 * 4)
  }
}

test('a real gap in either lead is not evidence of four continuous rail connections', () => {
  for (const [x, y] of [[294, 273], [355, 220]]) {
    const photo = printedOptions()
    interruptLead(photo, x, y, y + 10)
    assert.equal(printedParallelMeter(photo, optionRegions.D), undefined)
  }
})

test('an intentionally series-connected voltmeter keeps its topology with the same printed symbols', () => {
  const photo = printedOptions()
  // Leave E connected only to the top rail and V only to the bottom, then join their free leads.
  interruptLead(photo, 294, 278, 306)
  interruptLead(photo, 355, 201, 226)
  function wire(left, top, right, bottom) {
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const pixel = (y * photo.width + x) * 4
        photo.data.fill(38, pixel, pixel + 3)
      }
    }
  }
  wire(294, 276, 325, 277)
  wire(324, 227, 325, 277)
  wire(324, 227, 355, 228)
  assert.equal(printedParallelMeter(photo, optionRegions.D), undefined)
})

function printedReading() {
  const rows = [[
    { id: 'L1', kind: 'lamp', aSide: 'top' }, { id: 'E', kind: 'cell', aSide: 'top' },
    { id: 'V', kind: 'voltmeter', aSide: 'top' }, { id: 'L2', kind: 'lamp', aSide: 'top' },
  ], [{ id: 'S', kind: 'switch', aSide: 'left' }]]
  return { choice: true, diagrams: [
    {
      label: 'A', region: optionRegions.A,
      rows: [[{ id: 'L1', kind: 'lamp' }, { id: 'V', kind: 'voltmeter' }], [{ id: 'L2', kind: 'lamp' }],
        [{ id: 'E', kind: 'cell', aSide: 'left' }, { id: 'S', kind: 'switch', aSide: 'left' }]],
      nets: [['E.a', 'L1.a'], ['L1.b', 'V.a', 'L2.a'], ['V.b', 'L2.b', 'S.b'], ['E.b', 'S.a']],
      openSwitches: ['S'], bridges: [],
    },
    {
      label: 'D', region: optionRegions.D, rows,
      nets: [['L1.a', 'E.a', 'V.a', 'L2.a'], ['L1.b', 'S.a'], ['E.b', 'V.b', 'L2.b', 'S.b']],
      openSwitches: ['S'], bridges: [],
    },
  ] }
}

function photoUpload() {
  const photo = printedOptions(), upload = new UploadedCircuits(false)
  upload.regionMeter = region => printedParallelMeter(photo, region)
  return upload
}

test('a conflicting option can be corrected only by fixing the electrical reading', () => {
  const upload = photoUpload(), bad = printedReading(), d = bad.diagrams[1]
  d.nets = [['L1.a', 'E.a', 'L2.a'], ['E.b', 'V.a'], ['L1.b', 'S.a'], ['V.b', 'L2.b', 'S.b']]
  assert.throws(() => upload.read(bad), /原图 D.*独立并联支路/)
  assert.equal(upload.awaitingRead, true)
  upload.discardRejectedReading()
  d.region = [0, 525, 480, 1000]
  assert.throws(() => upload.read(bad), /原图 D.*图框/)
  d.region = [570, 590, 980, 990]
  assert.throws(() => upload.read(bad), /原图 D.*独立并联支路/)
  delete d.region
  assert.throws(() => upload.read(bad), /原图 D.*图框/)
  assert.throws(() => upload.read({ choice: false, diagrams: [bad.diagrams[0]] }), /原图 D/)
  assert.deepEqual(upload.read(printedReading()).diagrams.map(d => d.label), ['A', 'D'])
})

test('option boxes must be valid and separate; evidence cannot be bypassed with legacy component names', () => {
  const upload = photoUpload(), reading = printedReading(), d = reading.diagrams[1]
  d.region = [500, 200, 20, 400]
  assert.throws(() => upload.read(reading), /原图 D.*图框/)
  d.region = optionRegions.A
  assert.throws(() => upload.read(reading), /重叠/)
  d.region = optionRegions.D
  d.rows = d.rows.map(row => row.map(p => p.id))
  assert.throws(() => upload.read(reading), /原图 D.*元件对象/)
  assert.equal(upload.awaitingRead, true)
})

test('meter polarity, a separate rail short and intentional series wiring outside the evidenced region are preserved', () => {
  const reading = printedReading(), d = reading.diagrams[1]
  d.rows[0][2].aSide = 'bottom'
  d.nets[0][2] = 'V.b'
  d.nets[2][1] = 'V.a'
  // No source-to-meter parallel evidence is present in A, so a series candidate there stays admissible.
  reading.diagrams[0].nets = [['E.a', 'V.a'], ['V.b', 'L1.a'], ['L1.b', 'L2.a'], ['L2.b', 'S.a'], ['S.b', 'E.b']]
  assert.doesNotThrow(() => photoUpload().read(reading))
  d.nets = [[...d.nets[0], ...d.nets[2]], d.nets[1]]
  assert.doesNotThrow(() => photoUpload().read(reading))
})

test('same-side rail contacts are physical wires, even when the submitted switch is closed', () => {
  const reading = printedReading(), d = reading.diagrams[1]
  d.nets = [['E.a', 'V.a', 'L1.a', 'L2.a'], ['E.b', 'S.a', 'L1.b'], ['S.b', 'V.b', 'L2.b']]
  d.openSwitches = []
  assert.throws(() => photoUpload().read(reading), /原图 D.*E\.b.*V\.b/)
})

test('a clear spatial offset needs unambiguous columns across different submitted rows', () => {
  const reading = printedReading(), d = reading.diagrams[1]
  const [meter] = d.rows[0].splice(2, 1)
  d.rows[1].push(meter)
  assert.throws(() => photoUpload().read(reading), /原图 D.*col/)
  d.rows[0][1].col = 1
  meter.col = 1
  assert.throws(() => photoUpload().read(reading), /原图 D.*右方/)
  meter.col = 2
  assert.doesNotThrow(() => photoUpload().read(reading))
})

function graphsFromReadings(diagrams) {
  return diagrams.map(({ label, rows, components, nets, openSwitches }) => ({
    title: label, checked: false,
    parts: rows.flatMap((ids, row) => ids.map((id, column) => {
      const part = components.find(p => p.id === id)
      return { ...part, name: id, x: 100 * (part.col ?? column), y: 100 * row, closed: !openSwitches.includes(id) }
    })),
    wires: nets.flatMap(net => net.slice(1).map(pin => [net[0], pin])),
  }))
}

test('a verified reading still checks the actual positions when a separate precise drawing is submitted', () => {
  const reading = printedReading(), d = reading.diagrams[1], upload = photoUpload()
  const [meter] = d.rows[0].splice(2, 1)
  d.rows[0][1].col = 1
  d.rows[0][2].col = 3
  meter.col = 2
  d.rows[1].push(meter)
  const graphs = graphsFromReadings(upload.read(reading).diagrams)
  const moved = structuredClone(graphs)
  moved[1].parts.find(p => p.id === 'V').x = 100
  assert.throws(() => upload.acceptDrawing(moved), /原图 D.*独立并联支路/)
  assert.doesNotThrow(() => upload.acceptDrawing(graphs))
})

test('one local observation does not constrain which of several cells or meters it saw', () => {
  for (const kind of ['cell', 'voltmeter']) {
    const reading = printedReading(), d = reading.diagrams[1], upload = photoUpload()
    d.rows[0].push({ id: 'Extra', kind, aSide: 'bottom' })
    d.nets[0].push('Extra.b')
    d.nets[2].push('Extra.a')
    const graphs = graphsFromReadings(upload.read(reading).diagrams)
    assert.doesNotThrow(() => upload.acceptDrawing(graphs))
  }
})

test('option photos without voltmeters continue to accept existing readings without bounding boxes', () => {
  const reading = printedReading()
  for (const d of reading.diagrams) {
    delete d.region
    d.rows.flat().find(p => p.kind === 'voltmeter').kind = 'lamp'
  }
  assert.doesNotThrow(() => photoUpload().read(reading))
})

test('a slightly clipped border is retried locally and an inconclusive long plate does not impose polarity', () => {
  const reading = printedReading(), d = reading.diagrams[1]
  d.region = [535, 565, 1000, 970]
  d.nets[0][2] = 'V.b'
  d.nets[2][1] = 'V.a'
  assert.throws(() => photoUpload().read(reading), /原图 D.*独立并联支路/)

  const ambiguous = new UploadedCircuits(false)
  ambiguous.regionMeter = r => r[0] > 500 ? {
    axis: 'vertical', rails: ['top', 'bottom'], meterPosition: 'right',
  } : undefined
  d.rows[0][1].aSide = 'bottom'
  assert.doesNotThrow(() => ambiguous.read(reading))
})
