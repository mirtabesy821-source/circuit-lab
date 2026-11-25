import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'

const sourceRoot = new URL('../src/', import.meta.url).href
globalThis.__API_ORIGIN__ = ''
const resolver = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(sourceRoot) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url === sourceRoot + 'services/api/client.ts') {
      const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' })
      return { format: 'module', shortCircuit: true, source }
    }
    return next(url, context)
  },
})
const { completeCanvasReply, getSessionCanvas } =
  await import('../src/features/experiment/sessionCanvas.ts')
resolver.deregister()
delete globalThis.__API_ORIGIN__

const template = { action: 'open_experiment', circuit: 'two_lamps_series', switchPosition: 'main' }
const edit = {
  action: 'edit_circuit',
  edits: [{ op: 'add', kind: 'voltmeter', id: 'V1', x: 180, y: 140 }],
}
const fence = (lang, object) => ['```' + lang, JSON.stringify(object), '```'].join('\n')
const makeReply = (text, extra) => ({
  id: 'a',
  role: 'assistant',
  status: 'done',
  blocks: [{ type: 'text', text }],
  ...extra,
})
const canvas = (...messages) => getSessionCanvas({ messages }, (key) => key)

test('templates and edits use the same validation in circuit fences, JSON fences and raw JSON', () => {
  for (const format of [
    (value) => fence('circuit', value),
    (value) => fence('json', value),
    JSON.stringify,
  ]) {
    assert.ok(canvas(completeCanvasReply(makeReply(format(template)))).drawing)
    const edited = completeCanvasReply(makeReply(format(edit)))
    assert.equal(edited.workspace.graphs[0].parts[0].kind, 'voltmeter')
    const invalid = { ...template, wires: [] }
    assert.match(
      canvas(completeCanvasReply(makeReply(format(invalid)))).notice.text,
      /无法表示的字段/
    )
    assert.throws(
      () => completeCanvasReply(makeReply(format({ ...edit, edits: [] }))),
      /画布修改指令无效/
    )
  }
})
test('explicit circuit fence wins; JSON samples, competing blocks and unknown actions do not execute', () => {
  const code = fence('json', template)
  const question = { action: 'clarify', question: '接在哪条支路？' }
  assert.equal(
    canvas(makeReply(code + '\n\n' + fence('circuit', question))).notice.text,
    question.question
  )
  for (const text of ['例如\n\n' + code, code + '\n\n' + fence('json', edit), '只做口头分析。']) {
    const result = canvas(completeCanvasReply(makeReply(text)))
    assert.equal(result.drawing, undefined)
    assert.match(result.notice.text, /没有可执行的绘图指令/)
    assert.equal(result.retryId, 'a')
  }
  for (const text of [fence('json', { action: 'made_up' }), '{"voltage":3}', '[]']) {
    const result = canvas(completeCanvasReply(makeReply(text)))
    assert.equal(result.drawing, undefined)
    assert.match(result.notice.text, /动作/)
    assert.equal(result.retryId, 'a')
  }
  assert.throws(() => completeCanvasReply(makeReply('{"action":')), /JSON 不完整或格式有误/)
})
test('a truncated or malformed reply preserves the previous drawing and identifies the retry target', () => {
  const older = makeReply(fence('circuit', template), { id: 'older' })
  for (const [reply, problem] of [
    [makeReply(fence('json', edit), { stopReason: 'max_tokens' }), /输出上限/],
    [makeReply('{"action":'), /JSON 不完整或格式有误/],
    [makeReply(''), /没有可执行的绘图指令/],
  ]) {
    const result = canvas(older, reply)
    assert.equal(result.drawing.replyId, 'older')
    assert.equal(result.retryId, 'a')
    assert.match(result.notice.text, problem)
  }
  const refusal = canvas(older, makeReply(fence('json', edit), { stopReason: 'refusal' }))
  assert.equal(refusal.drawing.replyId, 'older')
  assert.equal(refusal.retryId, undefined)
  assert.ok(refusal.notice.text)
  assert.equal(
    canvas(makeReply('', { status: 'error', error: { kind: 'protocol', message: '连接失败' } }))
      .notice.text,
    '连接失败'
  )
})
