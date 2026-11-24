import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseExperimentResponse } from '../src/features/experiment/contract.ts'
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
