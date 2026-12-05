import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const src = new URL('../src/', import.meta.url).href
const hook = registerHooks({ resolve(id, context, next) {
  return next(context.parentURL?.startsWith(src) && id.startsWith('.') && id.endsWith('.js') ? id.slice(0, -3) + '.ts' : id, context)
} })
const { openConversationMic } = await import('../src/services/speech/conversationMic.ts')
const { startRecording } = await import('../src/services/speech/recorder.ts')
hook.deregister()

function microphone(t, permission) {
  const track = Object.assign(new EventTarget(), { readyState: 'live', stops: 0, stop() { this.stops++ } })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const device = { requests: 0, constraints: undefined, async getUserMedia(constraints) {
    device.requests++
    device.constraints = constraints
    if (permission) { await permission }
    return stream
  } }
  let context, processor
  const node = () => ({ connect() {}, disconnect() {} })
  class FakeAudioContext extends EventTarget {
    state = 'suspended'
    sampleRate = 16000
    destination = node()
    closes = 0
    constructor() { super(); context = this }
    async resume() { this.state = 'running' }
    async close() { this.state = 'closed'; this.closes++ }
    createMediaStreamSource() { return node() }
    createAnalyser() { return node() }
    createScriptProcessor(size) { processor = { ...node(), size }; return processor }
  }
  function replace(target, key, value) {
    const old = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, value })
    t.after(() => { if (old) { Object.defineProperty(target, key, old) } else { delete target[key] } })
  }
  replace(navigator, 'mediaDevices', device)
  replace(globalThis, 'AudioContext', FakeAudioContext)
  const abort = new AbortController()
  const starts = [], wavs = [], errors = []
  const open = () => openConversationMic({
    onSpeechStart: () => starts.push('start'), onUtterance: wav => wavs.push(wav), onError: error => errors.push(error),
  }, abort.signal)
  function feed(milliseconds, amplitude) {
    const block = Float32Array.from({length: processor.size}, (_, i) => amplitude * Math.sin(i * Math.PI / 8))
    for (let i = 0; i < Math.ceil(milliseconds * 16 / block.length); i++) {
      processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => block } })
    }
  }
  return { device, open, feed, starts, wavs, errors, abort, track, get context() { return context } }
}

test('a conversation reserves the mic during permission and playback; dictation can start after close', async t => {
  const permission = Promise.withResolvers()
  const mic = microphone(t, permission.promise)
  const opening = mic.open()
  await assert.rejects(startRecording(() => {}), { name: 'MicrophoneBusyError' })
  permission.resolve()
  const conversation = await opening
  await assert.rejects(startRecording(() => {}), { name: 'MicrophoneBusyError' })
  assert.equal(mic.device.requests, 1)
  assert.equal(mic.track.stops, 0)
  conversation.close()
  const dictation = await startRecording(() => {})
  t.after(dictation.cancel)
  const dictationContext = mic.context
  await assert.rejects(mic.open(), { name: 'MicrophoneBusyError' })
  assert.equal(mic.context, dictationContext)
  assert.equal(mic.device.requests, 2)
  assert.equal(mic.track.stops, 1)
})

test('cancelling pending dictation releases the mic; a late grant cannot stop the next conversation', async t => {
  const mic = microphone(t)
  const old = Promise.withResolvers()
  const grant = mic.device.getUserMedia.bind(mic.device)
  let requests = 0
  mic.device.getUserMedia = async options => {
    const stream = await grant(options)
    if (++requests === 1) await old.promise
    return stream
  }
  const abort = new AbortController()
  const opening = startRecording(() => {}, abort.signal)
  await assert.rejects(mic.open(), { name: 'MicrophoneBusyError' })
  abort.abort()
  await assert.rejects(opening, { name: 'AbortError' })
  const call = await mic.open()
  t.after(call.close)
  old.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mic.track.stops, 0)
  await assert.rejects(startRecording(() => {}), { name: 'MicrophoneBusyError' })
  call.close()
  assert.equal(mic.track.stops, 1)
})

test('dictation releases ownership on denial and device loss', async t => {
  const mic = microphone(t)
  const grant = mic.device.getUserMedia.bind(mic.device)
  mic.device.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError') }
  await assert.rejects(startRecording(() => {}), { name: 'NotAllowedError' })
  mic.device.getUserMedia = grant
  const errors = []
  const recording = await startRecording(() => {}, undefined, error => errors.push(error))
  t.after(recording.cancel)
  mic.track.dispatchEvent(new Event('ended'))
  assert.equal(errors.length, 1)
  const call = await mic.open()
  call.close()
})

test('one mic records separate speech turns, preserves quiet pauses, and ignores background and clicks', async t => {
  const mic = microphone(t)
  const capture = await mic.open()
  t.after(capture.close)
  assert.equal(mic.device.constraints.audio.echoCancellation, true)
  mic.feed(1000, 0.002)
  mic.feed(1, 0.2)
  mic.feed(1000, 0)
  assert.deepEqual(mic.starts, [])
  mic.feed(200, 0.09)
  assert.equal(mic.starts.length, 1)
  mic.feed(220, 0)
  mic.feed(250, 0.07)
  assert.equal(mic.wavs.length, 0)
  mic.feed(1200, 0)
  mic.feed(200, 0.07)
  mic.feed(1200, 0)
  assert.equal(mic.device.requests, 1)
  assert.equal(mic.starts.length, 2)
  assert.equal(mic.wavs.length, 2)
  const wav = Buffer.from(await mic.wavs[0].arrayBuffer())
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt16LE(34), 16)
  assert.equal(wav.readUInt32LE(40), wav.length - 44)
  assert.ok(wav.length > 16000 * 2 * 0.5 && wav.length < 16000 * 2 * 1.5)
})

test('a long continuous question stays together until the speaker pauses', async t => {
  const mic = microphone(t)
  const capture = await mic.open()
  t.after(capture.close)
  mic.feed(31500, 0.08)
  assert.equal(mic.wavs.length, 0)
  mic.feed(1100, 0)
  assert.equal(mic.starts.length, 1)
  assert.equal(mic.wavs.length, 1)
  assert.ok(mic.wavs[0].size > 44 + 16000 * 2 * 31)
})

test('overlong speech stops with a visible error and submits no partial question', async t => {
  const mic = microphone(t)
  const capture = await mic.open()
  t.after(capture.close)
  mic.feed(111000, 0.08)
  mic.feed(1200, 0)
  assert.equal(mic.starts.length, 1)
  assert.equal(mic.wavs.length, 0)
  assert.equal(mic.errors.length, 1)
  assert.match(mic.errors[0].message, /110 秒/)
  assert.equal(mic.track.stops, 1)
  assert.equal(mic.context.closes, 1)
})

test('cancellation during permission prompt rejects promptly and releases a later grant', async t => {
  const permission = Promise.withResolvers()
  const mic = microphone(t, permission.promise)
  const opening = mic.open()
  mic.abort.abort()
  await assert.rejects(opening, { name: 'AbortError' })
  permission.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mic.track.stops, 1)
  assert.equal(mic.context.closes, 1)
  assert.deepEqual(mic.errors, [])
})

test('permission denial rejects opening and closes the audio context', async t => {
  const denied = new DOMException('Access denied', 'NotAllowedError')
  const mic = microphone(t, Promise.reject(denied))
  await assert.rejects(mic.open(), { name: 'NotAllowedError' })
  assert.equal(mic.context.closes, 1)
  assert.equal(mic.track.stops, 0)
})

test('an ended track reports one interruption and discards unfinished speech', async t => {
  const mic = microphone(t)
  const capture = await mic.open()
  mic.feed(200, 0.1)
  mic.track.dispatchEvent(new Event('ended'))
  mic.track.dispatchEvent(new Event('ended'))
  capture.close()
  mic.abort.abort()
  mic.feed(1200, 0)
  assert.equal(mic.errors.length, 1)
  assert.ok(mic.errors[0] instanceof Error)
  assert.equal(mic.wavs.length, 0)
  assert.equal(mic.track.stops, 1)
  assert.equal(mic.context.closes, 1)
})

test('ending a conversation discards the active turn and stops listening', async t => {
  const mic = microphone(t)
  const capture = await mic.open()
  mic.feed(250, 0.1)
  mic.abort.abort()
  capture.close()
  mic.feed(1000, 0)
  mic.feed(250, 0.1)
  assert.equal(mic.starts.length, 1)
  assert.deepEqual(mic.wavs, [])
  assert.deepEqual(mic.errors, [])
  assert.equal(mic.track.stops, 1)
  assert.equal(mic.context.closes, 1)
})
