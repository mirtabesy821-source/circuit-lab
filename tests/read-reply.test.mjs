import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const src = new URL('../src/', import.meta.url).href
const hook = registerHooks({ resolve(id, context, next) {
  return next(context.parentURL?.startsWith(src) && id.startsWith('.') && id.endsWith('.js') ? id.slice(0, -3) + '.ts' : id, context)
} })
const { readReply } = await import('../src/services/speech/readReply.ts')
hook.deregister()

function installSpeech(t, autoEnd = false) {
  const spoken = []
  const synthesis = {
    speak(utterance) {
      spoken.push(utterance)
      if (autoEnd) { queueMicrotask(() => utterance.onend()) }
    },
    cancel: t.mock.fn(),
  }
  class Utterance {
    constructor(text) { this.text = text }
  }
  for (const [name, value] of [['window', { speechSynthesis: synthesis }], ['SpeechSynthesisUtterance', Utterance]]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (previous) { Object.defineProperty(globalThis, name, previous) }
      else { delete globalThis[name] }
    })
  }
  return { synthesis, spoken }
}

test('speaks phrases one at a time in the requested language and bounds long phrases', async t => {
  const { spoken } = installSpeech(t)
  const longPhrase = 'a'.repeat(220)
  const playback = readReply('第一句。\n第二句！\n' + longPhrase, 'zh-CN', new AbortController().signal)
  assert.deepEqual(spoken.map(u => u.text), ['第一句。'])
  spoken[0].onend()
  await Promise.resolve()
  assert.deepEqual(spoken.map(u => u.text), ['第一句。', '第二句！'])
  spoken[1].onend()
  await Promise.resolve()
  assert.equal(spoken.length, 3)
  assert.ok(spoken[2].text.length < longPhrase.length)
  spoken[2].onend()
  await Promise.resolve()
  spoken[3].onend()
  await playback
  assert.equal(spoken.slice(2).map(u => u.text).join(''), longPhrase)
  assert.ok(spoken.every(u => u.lang === 'zh-CN' && u.onend === null && u.onerror === null))
})

test('interrupting an active phrase cancels the device and discards unread text even after a late end', async t => {
  const { spoken, synthesis } = installSpeech(t)
  const controller = new AbortController()
  const playback = readReply('First. Second.', 'en-US', controller.signal)
  const lateEnd = spoken[0].onend
  controller.abort()
  lateEnd()
  await assert.rejects(playback, error => error === controller.signal.reason)
  assert.equal(synthesis.cancel.mock.callCount(), 1)
  assert.deepEqual(spoken.map(u => u.text), ['First.'])
  assert.equal(spoken[0].onend, null)
  assert.equal(spoken[0].onerror, null)
})

test('keeps decimal readings and dotted circuit terminals in the same utterance', async t => {
  const { spoken } = installSpeech(t, true)
  await readReply('电流为 0.25 A。Connect JvoltReturn.a to L2.b. 然后读 .5 安。', 'zh-CN', new AbortController().signal)
  assert.deepEqual(spoken.map(u => u.text), ['电流为 0.25 A。', 'Connect JvoltReturn.a to L2.b.', '然后读 .5 安。'])
})

test('moves a terminal across the length boundary intact and splits an oversized token within budget', async t => {
  const { spoken } = installSpeech(t, true)
  const prefix = '先'.repeat(158)
  const longToken = 'R'.repeat(350)
  await readReply(prefix + 'JvoltReturn.a。' + longToken, 'zh-CN', new AbortController().signal)
  const phrases = spoken.map(u => u.text)
  assert.deepEqual(phrases.slice(0, 2), [prefix, 'JvoltReturn.a。'])
  assert.deepEqual(phrases.slice(2).map(phrase => phrase.length), [160, 160, 30])
  assert.equal(phrases.slice(2).join(''), longToken)
})

test('an abort between phrases or before playback cannot dispatch another phrase', async t => {
  const { spoken } = installSpeech(t)
  const controller = new AbortController()
  const playback = readReply('First. Second.', 'en-US', controller.signal)
  spoken[0].onend()
  controller.abort()
  await assert.rejects(playback, { name: 'AbortError' })
  await assert.rejects(readReply('New reply.', 'en-US', controller.signal), { name: 'AbortError' })
  assert.deepEqual(spoken.map(u => u.text), ['First.'])
})

test('a speech engine error or synchronous refusal rejects the reply and never starts the next phrase', async t => {
  const { spoken, synthesis } = installSpeech(t)
  const signal = new AbortController().signal
  const playback = readReply('First. Next.', 'en-US', signal)
  const lateEnd = spoken[0].onend
  spoken[0].onerror({ error: 'audio-hardware' })
  lateEnd()
  await assert.rejects(playback, /audio-hardware/)
  assert.deepEqual(spoken.map(u => u.text), ['First.'])
  const refused = new Error('Speech engine unavailable')
  const speak = t.mock.method(synthesis, 'speak', () => { throw refused })
  await assert.rejects(readReply('First. Next.', 'en-US', signal), error => error === refused)
  assert.equal(speak.mock.callCount(), 1)
  assert.equal(speak.mock.calls[0].arguments[0].onend, null)
})
