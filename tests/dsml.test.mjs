import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dsmlPrefixLength, dsmlStart, parseDsmlCalls } from '../src/services/api/dsml.ts'

const allowed = new Set(['compose_circuit', 'verify_circuit'])
const attribute = (tag, name, flag, raw) =>
  `<｜DSML｜${tag} name="${name}" string="${flag}">${raw}</｜DSML｜${tag}>`
const call = (tag, name, parameters = '') =>
  `<｜DSML｜${tag} name="${name}">\n${parameters}\n</｜DSML｜${tag}>`
const envelope = (tag, calls) => `<｜DSML｜${tag}>\n${calls}\n</｜DSML｜${tag}>`
const withArgs = (args) => envelope(' calls', call(' invoke', 'compose_circuit', args))

test('parses complete current and legacy envelopes, preserving argument types and call order', () => {
  for (const [outer, space] of [
    [' calls', ' '],
    ['calls', ''],
    ['tool_calls', ''],
  ]) {
    const param = space + 'parameter'
    const invoke = space + 'invoke'
    const parameters = [
      attribute(param, 'title', 'true', '  三灯并联\n<6V> & "E"  '),
      attribute(param, 'components', 'false', '[{"id":"L1"},{"id":"L2"}]'),
      attribute(param, 'closed', 'false', 'false'),
      attribute(param, 'x', 'false', '0'),
      attribute(param, 'y', 'false', 'null'),
      attribute(param, 'label', 'true', 'false'),
    ].join('\n')
    const source = envelope(
      outer,
      [call(invoke, 'compose_circuit', parameters), call(invoke, 'verify_circuit')].join('\n')
    )
    assert.deepEqual(parseDsmlCalls('\r\n' + source + '\n', allowed), [
      {
        name: 'compose_circuit',
        input: {
          title: '  三灯并联\n<6V> & "E"  ',
          components: [{ id: 'L1' }, { id: 'L2' }],
          closed: false,
          x: 0,
          y: null,
          label: 'false',
        },
      },
      { name: 'verify_circuit', input: {} },
    ])
  }
})

test('rejects an entire malformed, embedded, unadvertised or partial call group', () => {
  const arg = attribute(' parameter', 'nets', 'false', '[]')
  const valid = withArgs(arg)
  for (let length = 0; length < valid.length; length++) {
    assert.equal(parseDsmlCalls(valid.slice(0, length), allowed), undefined)
  }
  for (const source of [
    '思考过程：' + valid,
    valid + '继续',
    valid + valid,
    '```xml\n' + valid + '\n```',
    valid.replace('</｜DSML｜ calls>', '</｜DSML｜tool_calls>'),
    valid.replace('</｜DSML｜ parameter>', '</｜DSML｜parameter>'),
    valid.replace('string="false"', 'string="no"'),
    valid.replace('[]', 'not json'),
    valid.replace('[]', '[] extra'),
    withArgs(arg + arg),
    withArgs(arg + '<｜DSML｜ surprise>'),
    withArgs(attribute(' parameter', 'title', 'true', 'title<｜DSML｜ invoke>')),
    envelope(' calls', ''),
    envelope(' calls', call(' invoke', 'verify_circuit') + call(' invoke', 'unavailable')),
    valid.replaceAll('｜', '|'),
  ])
    assert.equal(parseDsmlCalls(source, allowed), undefined, source)
})

test('rejects duplicate and prototype keys through nested JSON and escaped names', () => {
  for (const name of ['__proto__', 'constructor', 'prototype']) {
    assert.equal(
      parseDsmlCalls(withArgs(attribute(' parameter', name, 'true', 'x')), allowed),
      undefined
    )
  }
  for (const raw of [
    '[{"id":1,"id":2}]',
    '{"m":{"k":1,"\\u006b":2}}',
    '[{"literal":{"\\u005f_proto__":1}}]',
    '{"constructor":{"prototype":{"flag":1}}}',
    '{"array":[{"prototype":1}]}',
  ])
    assert.equal(
      parseDsmlCalls(withArgs(attribute(' parameter', 'params', 'false', raw)), allowed),
      undefined,
      raw
    )
  const raw = '[{"text":"\\\"fake\\\": [{ }]", "k":1},{"k":2}]'
  assert.deepEqual(
    parseDsmlCalls(withArgs(attribute(' parameter', 'params', 'false', raw)), allowed)[0].input
      .params,
    JSON.parse(raw)
  )
})

test('buffers every possible marker split and reports the first marker, including closing tags', () => {
  for (const marker of ['<｜DSML｜', '</｜DSML｜']) {
    for (let split = 0; split < marker.length; split++) {
      const chunk = '答案 1 < 2。' + marker.slice(0, split)
      assert.equal(dsmlStart(chunk), -1)
      assert.equal(dsmlPrefixLength(chunk), split)
      const tail = chunk.slice(chunk.length - split)
      assert.equal(dsmlStart(tail + marker.slice(split) + ' invalid>'), 0)
    }
    assert.equal(dsmlStart('先答' + marker + ' invoke>正文' + marker), 2)
    assert.equal(dsmlPrefixLength(marker), 0)
  }
  for (const ordinary of ['3 < 4', '<div>', 'DSML', '2 </x', '<|DSML|tool_calls>']) {
    assert.equal(dsmlStart(ordinary), -1)
    assert.equal(dsmlPrefixLength(ordinary), 0)
  }
})
