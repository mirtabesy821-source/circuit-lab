import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const sourceRoot = new URL('../src/', import.meta.url).href
const resolver = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(sourceRoot) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
})

const { applyEdits, emptyWorkspace, templateWorkspace } =
  await import('../src/features/experiment/editorGraph.ts')
const { inspectCircuit } = await import('../src/features/experiment/inspectCircuit.ts')
const { executeCircuitTool, getCircuitClientTools } =
  await import('../src/features/experiment/circuitTools.ts')
const {
  MISCONCEPTION_PATTERNS,
  buildDefaultInquiryPrompt,
  buildInquirySystemAddendum,
  capturePredictionSnapshot,
  evaluatePredictionObservation,
} = await import('../src/features/experiment/inquiryMode.ts')
const { formatPinFriendly, formatPinShort, pinBadge } =
  await import('../src/features/experiment/pinLabels.ts')
resolver.deregister()

test('buildDefaultInquiryPrompt generates switch-closing and lamp-removal prompts', () => {
  const parallel = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_parallel',
    switchPosition: 'main',
  }).graphs[0]

  const openPrompt = buildDefaultInquiryPrompt(parallel, inspectCircuit(parallel))
  assert.ok(openPrompt)
  assert.equal(openPrompt.lockControls, true)
  assert.match(openPrompt.question, /开关 S/)
  assert.ok(openPrompt.options.includes('全部正常发光'))
  const primary = buildDefaultInquiryPrompt(parallel, inspectCircuit(parallel), 'primary')
  const high = buildDefaultInquiryPrompt(parallel, inspectCircuit(parallel), 'high')
  assert.match(primary.question, /哪几盏灯会亮/)
  assert.match(high.question, /电流/)
  assert.notEqual(primary.question, high.question)

  const closed = applyEdits(parallel, [{ op: 'set', id: 'S', closed: true }])
  const removePrompt = buildDefaultInquiryPrompt(closed, inspectCircuit(closed))
  assert.ok(removePrompt)
  assert.match(removePrompt.question, /取下灯泡 L1/)
  assert.ok(removePrompt.options.some((o) => o.includes('继续亮')))
})

test('evaluatePredictionObservation detects waiting, match, and cognitive conflict', () => {
  const parallel = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_parallel',
    switchPosition: 'main',
  }).graphs[0]
  const closed = applyEdits(parallel, [{ op: 'set', id: 'S', closed: true }])
  const basePrompt = buildDefaultInquiryPrompt(closed, inspectCircuit(closed))
  assert.ok(basePrompt)

  const snap = capturePredictionSnapshot(closed)
  const promptWithMisconception = {
    ...basePrompt,
    prediction: {
      choice: '两盏一起熄灭（串联断路）',
      reason: '同时亮灭就是串联',
      submittedAt: 1000,
      ...snap,
    },
  }

  const waiting = evaluatePredictionObservation(closed, inspectCircuit(closed), promptWithMisconception)
  assert.equal(waiting.status, 'waiting')

  const afterRemove = applyEdits(closed, [{ op: 'set', id: 'L1', closed: false }])
  const conflict = evaluatePredictionObservation(
    afterRemove,
    inspectCircuit(afterRemove),
    promptWithMisconception
  )
  assert.equal(conflict.status, 'conflict')
  assert.match(conflict.headline, /认知冲突/)

  const correctPrompt = {
    ...basePrompt,
    prediction: {
      choice: '另一盏继续亮（互不影响）',
      submittedAt: 1000,
      ...snap,
    },
  }
  const match = evaluatePredictionObservation(afterRemove, inspectCircuit(afterRemove), correctPrompt)
  assert.equal(match.status, 'match')
})

test('inquiry mode restricts repair edit_circuit calls and enables set_inquiry_prompt and highlight_clue', () => {
  const inquiryTools = getCircuitClientTools({ inquiryMode: true, realLabMode: false })
  assert.ok(inquiryTools.some((t) => t.name === 'set_inquiry_prompt'))
  assert.ok(inquiryTools.some((t) => t.name === 'highlight_clue'))
  assert.ok(!inquiryTools.some((t) => t.name === 'register_real_lab_twin'))

  const ws = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_series',
    switchPosition: 'main',
  })

  // Non-empty canvas repair is blocked in inquiry mode
  const blocked = executeCircuitTool(
    'edit_circuit',
    { edits: [{ op: 'set', id: 'S', closed: true }] },
    ws,
    { inquiryMode: true, realLabMode: false }
  )
  assert.equal(blocked.isError, true)
  assert.match(blocked.output, /探究模式/)

  // Blank canvas construction is still allowed
  const blankInit = executeCircuitTool(
    'edit_circuit',
    { edits: [{ op: 'add', kind: 'cell', id: 'E', x: 150, y: 200 }] },
    emptyWorkspace(),
    { inquiryMode: true, realLabMode: false }
  )
  assert.equal(blankInit.isError, false)

  // Real-lab reconstruction is allowed even when inquiry mode is on
  const twinAllowed = executeCircuitTool(
    'edit_circuit',
    { edits: [{ op: 'set', id: 'S', closed: true }] },
    ws,
    { inquiryMode: true, realLabMode: true }
  )
  assert.equal(twinAllowed.isError, false)

  // set_inquiry_prompt and highlight_clue attach inquiry metadata
  const prompted = executeCircuitTool(
    'set_inquiry_prompt',
    {
      question: '断开 L1 后，L2 会不会熄灭？',
      options: ['继续亮', '熄灭'],
      targetAction: '点击取下 L1',
      misconception: '同时亮灭即串联',
    },
    ws,
    { inquiryMode: true }
  )
  assert.equal(prompted.isError, false)
  assert.equal(prompted.workspace.graphs[0].inquiry?.lockControls, true)

  const highlighted = executeCircuitTool(
    'highlight_clue',
    { clueIds: ['L1', 'S'], hintLevel: 2 },
    prompted.workspace,
    { inquiryMode: true }
  )
  assert.equal(highlighted.isError, false)
  assert.deepEqual(highlighted.workspace.graphs[0].inquiry?.clueIds, ['L1', 'S'])
  assert.equal(highlighted.workspace.graphs[0].inquiry?.hintLevel, 2)
})

test('buildInquirySystemAddendum includes anti-spoiler instructions and all 5 misconception rules', () => {
  const ws = templateWorkspace({
    action: 'open_experiment',
    circuit: 'two_lamps_series',
    switchPosition: 'main',
  })
  const addendum = buildInquirySystemAddendum(ws.graphs[0])
  assert.equal(MISCONCEPTION_PATTERNS.length, 5)
  assert.match(addendum, /禁止直接剧透和代改电路/)
  for (const item of MISCONCEPTION_PATTERNS) {
    assert.ok(addendum.includes(item.belief))
  }
})

test('pinLabels distinguishes component terminals accurately by polarity, role and orientation', () => {
  const parts = [
    { id: 'E', kind: 'cell', name: '电池', x: 100, y: 100, closed: true },
    { id: 'A', kind: 'ammeter', name: '电流表', x: 200, y: 100, closed: true, rotation: 270 },
    { id: 'V', kind: 'voltmeter', name: '电压表', x: 300, y: 100, closed: true, flipped: true },
    { id: 'Rp', kind: 'rheostat', name: '滑动变阻器', x: 100, y: 200, closed: true },
    { id: 'L1', kind: 'lamp', name: '灯泡 L1', x: 200, y: 200, closed: true },
    { id: 'L2', kind: 'lamp', name: '灯泡 L2', x: 300, y: 200, closed: true, flipped: true },
    { id: 'S', kind: 'switch', name: '开关', x: 400, y: 200, closed: false },
  ]

  assert.deepEqual(pinBadge('E.a', parts[0]), { text: 'E+', polarity: 'pos' })
  assert.deepEqual(pinBadge('E.b', parts[0]), { text: 'E−', polarity: 'neg' })
  assert.deepEqual(pinBadge('A.a', parts[1]), { text: 'A+', polarity: 'pos' })
  assert.deepEqual(pinBadge('A.b', parts[1]), { text: 'A−', polarity: 'neg' })
  assert.deepEqual(pinBadge('V.a', parts[2]), { text: 'V+', polarity: 'pos' })
  assert.deepEqual(pinBadge('V.b', parts[2]), { text: 'V−', polarity: 'neg' })
  assert.equal(formatPinShort('Rp.a', parts), 'RpA')
  assert.equal(formatPinShort('Rp.c', parts), 'RpC')
  assert.equal(formatPinShort('L1.a', parts), 'L1左')
  assert.equal(formatPinShort('L1.b', parts), 'L1右')
  // Flipped L2 swaps visual side while keeping port identity
  assert.equal(formatPinShort('L2.a', parts), 'L2右')
  assert.equal(formatPinShort('L2.b', parts), 'L2左')
  assert.equal(formatPinShort('S.a', parts), 'S左')
  assert.match(formatPinFriendly('A.a', parts), /A\+ 正接线柱/)
  assert.match(formatPinFriendly('Rp.d', parts), /RpD 右上滑杆端/)
})
