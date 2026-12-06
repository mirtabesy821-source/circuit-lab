import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const page = readFileSync(new URL('../循图问电-动态助手.html', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
function section(start, end) {
  const a = page.indexOf(start)
  const b = page.indexOf(end, a + start.length)
  assert.ok(a >= 0 && b > a, 'Missing script section: ' + start)
  return page.slice(a, b)
}

test('the two mic buttons are exclusive through permission prompts and release the physical source', async () => {
  const handles = []
  function stream() {
    const track = { readyState: 'live', stop() { this.readyState = 'ended' }, addEventListener() {} }
    return { get active() { return track.readyState === 'live' }, getTracks: () => [track], getAudioTracks: () => [track], clone: stream }
  }
  const window = { dispatchEvent() {} }
  const navigator = { mediaDevices: { async getUserMedia() { const s = stream(); handles.push(s); return s } } }
  vm.runInNewContext(section('window.xiaoluAudioAccess = ', '  function startCloud('), { window, navigator, Event, DOMException, addEventListener() {} })
  const mic = window.xiaoluAudioAccess
  const composer = mic.acquire({})
  const owner = {}
  assert.throws(() => mic.startRecognizer(owner), /先结束当前录音/)
  const first = await composer
  await assert.rejects(mic.acquire({}), /先结束当前录音/)
  assert.equal(handles[0].active, true)
  mic.release(first)
  assert.deepEqual([first.active, handles[0].active, mic.reusable()], [false, false, false])
  mic.startRecognizer(owner)
  await assert.rejects(mic.acquire({}), /先结束当前录音/)
  const second = await mic.acquire({}, undefined, owner)
  mic.release(first)
  assert.equal(second.active, true)
  mic.release(second)
  await assert.rejects(mic.acquire({}), /先结束当前录音/)
  mic.endRecognizer(owner)
  mic.startRecognizer(owner)
  const cancelled = mic.acquire({}, undefined, owner)
  mic.endRecognizer(owner)
  await assert.rejects(cancelled, /授权已结束/)
  const final = await mic.acquire({})
  mic.release(final)
  assert.equal(handles.length, 4)
  assert.ok(handles.every(s => !s.active))
})

test('a spoken question with a pending photo keeps the draft, and only an explicit photo question uses it', () => {
  const original = { text: '我还在写的草稿', attachments: [{ id: 'photo' }] }
  let drafts = new Map([[null, original]])
  let activeId = null
  let request, attachmentRequest
  const session = { messages: [] }
  const bridge = { hasPendingAttachments: () => true, readyToAnswer: () => true, streaming: () => false,
    pendingAttachmentText(text) { attachmentRequest = text; return { state: 'sent', id: 'session' } } }
  const context = { bridge, nativeCall: action => action(), iL: () => ({ ready: true, activeId }),
    i6: () => (activeId = 'session'), n5: { setState: fn => { drafts = fn({ drafts }).drafts } },
    n4: { vA: () => true }, iF: new Set(), iD: () => false, iN: () => session,
    rF: { R9: s => s.messages, nv: (s, anchor, messages) => ({ ...s, messages }) },
    r2: () => 'question', iQ: () => ({ id: 'answer' }), iW: (id, fn) => Object.assign(session, fn(session)),
    iY() {}, au: (id, reply, body) => { request = body } }
  const submit = vm.runInNewContext(
    section('function createXiaoluSession(', 'const xiaoluNative =') +
    'bridge.ask = ({' + section('    ask(text) {', '    reply(round) {') + '}).ask; let modelSession;\n' +
    section('  function asksAboutAttachment(', 'function enqueueLocal(') + 'submitVoice', context)
  submit('电流是什么？')
  assert.equal(request.question.content, '电流是什么？')
  assert.equal(request.question.files.length, 0)
  assert.doesNotMatch(JSON.stringify(request), /photo|我还在写的草稿/)
  assert.equal(drafts.get('session'), original)
  assert.equal(drafts.has(null), false)
  assert.equal(attachmentRequest, undefined)
  submit('请看这张题图，再讲解第一问。')
  assert.equal(attachmentRequest, '请看这张题图，再讲解第一问。')
  submit('这张图中有几个电阻？')
  assert.equal(attachmentRequest, '这张图中有几个电阻？')
  submit('不要看附件，电压的单位是什么？')
  assert.equal(request.question.content, '不要看附件，电压的单位是什么？')
})

test('explicitly asking about a photo submits the spoken prompt and restores the typed draft', () => {
  let text = '留着以后发的备注'
  let sent
  const ask = vm.runInNewContext(section('  function pendingAttachmentText(', '  return {\n    recordLocal') + 'pendingAttachmentText', {
    uploads: () => ({ id: 'chat', files: [{ id: 'photo' }], phase: 'ready' }), n4: { vA: () => true },
    iL: () => ({ ready: true, activeId: 'chat' }), iD: () => false,
    n6: () => ({ text }), n8: (id, value) => { text = value }, i9: () => { sent = text; text = ''; return true },
    iN: () => [{ id: 'reply' }], rF: { R9: s => s } })
  assert.equal(ask('请看这张题图。').state, 'sent')
  assert.equal(sent, '请看这张题图。')
  assert.equal(text, '留着以后发的备注')
})

test('barge-in cancels both a running model and a queued question; muting drains the final utterance once', async () => {
  let options, resume, finishText = '', released = 0
  const sent = [], stopped = [], cleared = []
  const context = {
    window: { xiaoluSettings: { enabled: true, continuous: true, stopSpeaking() {}, detectInterruption() {}, onRecognized: () => true },
      xiaoluAudioAccess: { reusable: () => false, status: () => 'granted' },
      createXiaoluRecognizer(callbacks) { options = callbacks; return {
        start() {}, async finish() { return finishText }, lockSpeaker: () => true, clearSpeaker() {}, close() { released++ } } } },
    bridge: { openVoiceChat() {}, stop: id => stopped.push(id), setVoiceDraft: text => text,
      clearVoiceDraft: text => cleared.push(text), streaming: () => false, dispatchVoiceDraft() {} },
    recording: undefined, modelSession: 'old-reply', voiceTurn: 1, pendingRound: 'old-round',
    conversationEpoch: 0, handling: Promise.resolve(), traveling: false, pose: 'idle', silenceMs: 4000,
    document: { getElementById: () => ({ hidden: true }) }, clearSafety() {}, updateBubbleVisibility() {},
    lookupController: undefined, modelDrawing: undefined,
    performance, clearTimeout, setTimeout: () => 1, dock: { dataset: {} }, micStatus() {}, show() {}, thought() {},
    delay: () => new Promise(resolve => { resume = resolve }), asksAboutAttachment: () => false,
    classify: () => undefined, submitVoice: text => { sent.push(text) } }
  vm.runInNewContext(section('  function newVoiceTurn()', 'function operation('), context)
  context.toggleMic()
  options.onSpeech(true)
  assert.deepEqual(stopped, ['old-reply'])
  assert.equal(context.pendingRound, undefined)
  options.onText('这句已经排队')
  context.acceptQuestion(context.recording)
  await Promise.resolve()
  options.onSpeech(true)
  resume()
  await context.handling
  assert.deepEqual(sent, [])
  context.modelSession = 'another-old-reply'
  finishText = '关麦前的最后一句。'
  await context.finishRecording()
  assert.equal(context.recording, undefined)
  assert.deepEqual(stopped, ['old-reply', 'another-old-reply'])
  resume()
  await context.handling
  assert.deepEqual(sent, [finishText])
  assert.deepEqual(cleared, ['这句已经排队', finishText])
  assert.equal(released, 1)
  options.onText('已经关麦后才到的文字')
  assert.deepEqual(sent, [finishText])
})

test('speaker echo resumes playback, while voice continuing after the speaker pauses can repeat the answer', () => {
  let now = 0, timeout, cancelled = 0
  const synth = { paused: false, getVoices: () => [], speak() {}, pause() { this.paused = true },
    resume() { this.paused = false }, cancel() { cancelled++ } }
  const SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
  const player = vm.runInNewContext('const preferences={enabled:true,readAloud:true};\n' +
    section('  const synth = window.speechSynthesis;', '  const disableButton=document.createElement(') +
    '({speak,onRecognized,detectInterruption})', {
    window: { speechSynthesis: synth, SpeechSynthesisUtterance }, SpeechSynthesisUtterance,
    performance: { now: () => now }, setTimeout: cb => (timeout = cb, 1), clearTimeout: () => { timeout = undefined } })
  player.speak('可以试试合上开关。')
  player.detectInterruption(true)
  assert.equal(synth.paused, true)
  assert.equal(player.onRecognized('合上开关'), false)
  timeout()
  assert.equal(synth.paused, false)
  assert.equal(cancelled, 0)
  player.detectInterruption(true)
  now += 300
  player.detectInterruption(false)
  assert.equal(cancelled, 1)
  assert.equal(synth.paused, false)
  assert.equal(player.onRecognized('合上开关'), true)
})

test('only matching microphone frames interrupt an answer before transcription', () => {
  const signals = []
  const audio = { currentTime: 0, sampleRate: 16000 }
  const speaker = vm.runInNewContext(section('function createSpeakerFilter()', 'function createSpeechGate(') + 'createSpeakerFilter()')
  const student = [50, 0.2, 0.4], visitor = [67, 1.8, 2.1]
  speaker.remember([student, student, student])
  assert.equal(speaker.lock(), true)
  const receive = vm.runInNewContext(section('    function receive(event)', '    async function openDevice()') + 'receive', {
    context: audio, gate: { inspect: frame => ({ opens: !!frame[0], voiced: !!frame[0], continues: !!frame[0], level: 1 }), learn() {} },
    utterance: undefined, recent: [], options: { speaker, onSpeech: signal => signals.push(signal), onMeterVoice() {} },
    voiceFeatures: frame => Array.from(frame), monitoring: true, meterFeatures: [], retained: [], pending() {},
    detected: false, lastActivity: 0, quietTimer: undefined, clearTimeout })
  function feed(count, features) {
    for (let i = 0; i < count; i++) {
      audio.currentTime += .064
      receive({ inputBuffer: { getChannelData: () => features } })
    }
  }
  feed(12, visitor)
  feed(3, student)
  feed(9, [0, 0, 0])
  assert.deepEqual(signals, [])
  feed(6, student)
  assert.deepEqual(signals, [true, false, false, false])
})
