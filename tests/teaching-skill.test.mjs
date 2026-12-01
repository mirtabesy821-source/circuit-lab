import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import service from '../cloudfunctions/middle-school-circuits/index.js'
import { circuitRows } from '../src/features/experiment/board.ts'
import { parseCircuitBlock, parseExperimentResponse } from '../src/features/experiment/contract.ts'
const hooks = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.endsWith('/teachingSkill.ts') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
})
const { loadTeachingSkill } = await import('../src/features/experiment/teachingSkill.ts')
hooks.deregister()

test('each generation loads the backend instructions, including after an update', async (t) => {
  const response = await service.main({ httpMethod: 'GET' })
  assert.equal(response.statusCode, 200)
  const skill = JSON.parse(response.body)
  const teachingCases = readFileSync(
    new URL(
'../cloudfunctions/middle-school-circuits/references/curriculum.md',
      import.meta.url
    ),
    'utf8'
  ).trim()
  assert.ok(skill.instructions.includes(teachingCases))
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(skill))
  const signal = new AbortController().signal
  const instructions = await loadTeachingSkill(signal)
  assert.ok(instructions.includes(skill.instructions))
  assert.ok(instructions.includes('最高优先级'))
  assert.ok(instructions.indexOf('最高优先级') < instructions.indexOf(skill.instructions))
  assert.match(instructions, /row/)
  assert.match(instructions, /nets/)
  assert.match(instructions, /rearrange:\s*false/)
  assert.match(instructions, /换种画法/)
  const measurementBlock = instructions.match(
    /```circuit\n([^\n]*voltmeter_ammeter_resistance[^\n]*)\n```/
  )
  assert.ok(measurementBlock, 'the client advertises the measurement template')
  assert.equal(parseCircuitBlock(measurementBlock[1]).connection, 'external')
  skill.instructions += '\n新增的课堂例题'
  assert.ok((await loadTeachingSkill(signal)).includes(skill.instructions))
  assert.equal(fetch.mock.callCount(), 2)
  for (const {
    arguments: [, options],
  } of fetch.mock.calls) {
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.signal.aborted, false)
  }
})

test('a missing skill or unknown protocol stops preparation', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  const signal = new AbortController().signal
  await assert.rejects(loadTeachingSkill(signal), /503/)
  fetch.mock.mockImplementation(async () =>
    Response.json({ id: 'middle-school-circuits', protocol: 2, instructions: 'x' })
  )
  await assert.rejects(loadTeachingSkill(signal), /无效/)
  assert.equal((await service.main({ httpMethod: 'POST' })).statusCode, 405)
})

test('answers and inquiry questions follow the selected school stage on every request', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    id: 'middle-school-circuits', protocol: 1, instructions: '课堂绘图规则',
  }))
  const signal = new AbortController().signal
  for (const [stage, label] of [['primary', '小学'], ['middle', '初中'], ['high', '高中']]) {
    const instructions = await loadTeachingSkill(signal, stage)
    assert.ok(instructions.includes('当前学生学段为' + label))
    assert.match(instructions, /set_inquiry_prompt/)
  }
})

test('each accepted control scheme places switches in the requested electrical paths', () => {
  const lamps = [
    { kind: 'lamp', name: 'L1' },
    { kind: 'lamp', name: 'L2' },
  ]
  const positions = {
    main: [['S', 'E'], ['load-0'], ['load-1']],
    branches: [['E'], ['S1', 'load-0'], ['S2', 'load-1']],
    main_and_branches: [
      ['S', 'E'],
      ['S1', 'load-0'],
      ['S2', 'load-1'],
    ],
  }
  for (const [switchPosition, expected] of Object.entries(positions)) {
    const command = parseExperimentResponse({
      action: 'open_experiment',
      circuit: 'two_lamps_parallel',
      switchPosition,
    })
    const rows = circuitRows(lamps, 'parallel', false, command.switchPosition)
    assert.deepEqual(
      rows.map((parts) => parts.map((p) => p.id)),
      expected
    )
    if (switchPosition !== 'main') {
      assert.throws(
        () => parseExperimentResponse({ ...command, circuit: 'two_lamps_series' }),
        TypeError
      )
    }
  }
})

test('an unsupported connection or meter cannot silently disappear from a drawing', () => {
  for (const extra of [{ topology: 'series' }, { meter: 'voltmeter' }]) {
    assert.throws(
      () =>
        parseCircuitBlock(
          JSON.stringify({
            action: 'open_appliance_circuit',
            appliances: ['fridge', 'tv'],
            ...extra,
          })
        ),
      TypeError
    )
  }
})
