import assert from 'node:assert/strict'
import { test } from 'node:test'
import { liveLoads } from '../src/features/experiment/circuits.ts'
import { parseCircuitBlock, parseExperimentResponse } from '../src/features/experiment/contract.ts'
import {
  experimentExamples,
  interpretExperimentExample,
} from '../src/features/experiment/examples.ts'

for (const [name, { response }] of Object.entries(experimentExamples)) {
  test(`accepts the ${name} example`, () => {
    assert.deepEqual(parseExperimentResponse(JSON.parse(JSON.stringify(response))), response)
  })
}

test('rejects invalid service responses', () => {
  for (const value of [
    null,
    'open_experiment',
    {},
    { action: 'unexpected' },
    { ...experimentExamples.parallel.response, circuit: 'motor' },
    { ...experimentExamples.parallel.response, switchPosition: 'branch' },
    { ...experimentExamples.compare.response, circuits: ['two_lamps_series'] },
    { ...experimentExamples.compare.response, circuits: ['two_lamps_series', 'two_lamps_series'] },
    { action: 'clarify', question: ' ' },
    { action: 'unsupported' },
  ]) {
    assert.throws(() => parseExperimentResponse(value), TypeError)
  }
})

test('matches typed examples with spacing and punctuation', () => {
  assert.deepEqual(
    interpretExperimentExample({ text: ' 两盏灯并联, 一个总开关控制。 ' }),
    experimentExamples.parallel.response
  )
})

test('opens three independent branches for the household example', () => {
  const response = interpretExperimentExample({
    text: '我家有微波炉、冰箱和电视，它们组成的电路是什么样的？',
  })
  assert.deepEqual(parseExperimentResponse(response), {
    action: 'open_appliance_circuit',
    appliances: ['microwave', 'fridge', 'tv'],
  })
  assert.throws(() =>
    parseExperimentResponse({ action: 'open_appliance_circuit', appliances: ['tv', 'tv'] })
  )
  assert.throws(() =>
    parseExperimentResponse({ action: 'open_appliance_circuit', appliances: ['unknown'] })
  )
})

test('disconnecting a load preserves the other paths only in parallel', () => {
  assert.deepEqual(liveLoads('parallel', true, [true, false, true]), [true, false, true])
  assert.deepEqual(liveLoads('series', true, [true, false]), [false, false])
  assert.deepEqual(liveLoads('parallel', false, [true, false, true]), [false, false, false])
  assert.deepEqual(liveLoads('series', true, [true, true]), [true, true])
})

test('decodes completed drawings and requests for clarification from canvas replies', () => {
  const code = '{"action":"open_appliance_circuit","appliances":["fridge","tv"]}'
  assert.deepEqual(parseCircuitBlock(code), {
    action: 'open_appliance_circuit',
    appliances: ['fridge', 'tv'],
  })
  assert.throws(() => parseCircuitBlock(code.slice(0, -1)), SyntaxError)
  assert.deepEqual(parseCircuitBlock('{"action":"clarify","question":"怎样连接？"}'), {
    action: 'clarify',
    question: '怎样连接？',
  })
})

test('decodes both voltmeter–ammeter connections without silently discarding extra requirements', () => {
  const draw = (connection, fields = {}) =>
    parseCircuitBlock(
      JSON.stringify({
        action: 'open_experiment',
        circuit: 'voltmeter_ammeter_resistance',
        connection,
        ...fields,
      })
    )
  for (const connection of ['external', 'internal']) {
    assert.equal(draw(connection).connection, connection)
  }
  assert.throws(() => draw('series'), TypeError)
  assert.throws(() => draw(undefined), TypeError)
  assert.throws(() => draw('external', { switchPosition: 'branches' }), TypeError)
})

test('resolves both answers to a pending clarification', () => {
  const clarification = {
    originalText: '帮我搭两盏灯。',
    question: experimentExamples.clarify.response.question,
  }
  assert.deepEqual(
    interpretExperimentExample({ text: '希望', clarification }),
    experimentExamples.parallel.response
  )
  assert.deepEqual(
    interpretExperimentExample({ text: '不希望', clarification }),
    experimentExamples.series.response
  )
})

test('reports unknown inputs and answers without a question', () => {
  for (const text of ['随便说一句', '希望']) {
    assert.deepEqual(interpretExperimentExample({ text }), { action: 'example_not_found' })
  }
})
