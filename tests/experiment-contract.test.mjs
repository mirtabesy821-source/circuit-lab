import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseExperimentResponse } from '../src/features/experiment/contract.ts'
import { experimentExamples } from '../src/features/experiment/examples.ts'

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
