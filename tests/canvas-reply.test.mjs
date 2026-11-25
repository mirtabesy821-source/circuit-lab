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
const { completeCanvasReply, getSessionCanvas, conversationText } =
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

test('AI edits record just the surviving changes and describe removed connections', () => {
  const base = canvas(makeReply(fence('circuit', template))).drawing.workspace
  const g = base.graphs[0], [from,to] = g.wires[0]
  const result = completeCanvasReply(makeReply(fence('circuit', { action: 'edit_circuit', edits: [
    { op: 'set', id: 'S', closed: true }, { op: 'disconnect', from, to },
  ] })), base)
  assert.deepEqual(result.workspace.graphs[0].changes, { parts: ['S'], wires: [], removedParts: [], removedWires: [[from,to]] })
  assert.equal(base.graphs[0].changes, undefined)
  const restored = completeCanvasReply(makeReply(fence('circuit', template)), result.workspace)
  assert.deepEqual(restored.workspace.graphs[0].changes, { parts: ['S'], wires: [[from,to].sort().join('|')], removedParts: [], removedWires: [] })
})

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
    assert.equal(result.notice, undefined)
    assert.equal(result.retryId, undefined)
  }
  for (const text of [fence('json', { action: 'made_up' }), '{"voltage":3}', '[]']) {
    const result = canvas(completeCanvasReply(makeReply(text)))
    assert.equal(result.drawing, undefined)
    assert.match(result.notice.text, /动作/)
    assert.equal(result.retryId, 'a')
  }
  assert.throws(() => completeCanvasReply(makeReply('{"action":')), /JSON 不完整或格式有误/)
})
test('an uploaded problem draws and explains in one reply; follow-up analysis preserves that drawing', () => {
  const question = { id: 'photo', role: 'user', files: [{ id: 'image' }], content: '' }
  const explanation = 'L1 和 L2 依次接入同一回路。断开 S 后，两灯都熄灭。'
  const reply = makeReply(explanation + '\n\n' + fence('circuit', template))
  const drawing = canvas(question, reply).drawing
  assert.equal(drawing.uploadId, question.id)
  assert.equal(conversationText(reply), explanation)
  const follow = makeReply('因为串联电路只有一条电流路径。', { id: 'follow' })
  const result = canvas(question, reply, { id: 'q2', role: 'user', content: '为什么？', files: [] }, follow)
  assert.equal(result.drawing.workspace, drawing.workspace)
  assert.equal(result.drawing.uploadId, question.id)
  assert.equal(result.notice, undefined)
  assert.equal(conversationText(follow), follow.blocks[0].text)
  assert.equal(conversationText(makeReply(explanation + '\n\n```circuit\n{"action":', { status: 'streaming' })), explanation)
  assert.match(canvas(question, follow).notice.text, /尚未绘制/)
  assert.equal(conversationText(makeReply(fence('circuit', {action:'clarify', question:'S 是否闭合？'}))), 'S 是否闭合？')
  assert.equal(conversationText(makeReply('照片右侧被遮挡。\n\n' + fence('circuit', {action:'clarify', question:'S 是否闭合？'}))), '照片右侧被遮挡。\n\nS 是否闭合？')
})

test('a drawing-only answer explains the observed state of the drawn circuit', () => {
  const reply = completeCanvasReply(makeReply(fence('circuit', template)))
  const text = conversationText(reply)
  assert.match(text, /L1 灭，L2 灭/)
  assert.match(text, /断开/)
  assert.ok(!text.includes('edit_circuit'))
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
