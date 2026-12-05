import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const html = readFileSync(new URL('../循图问电-动态助手.html', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const featuresSource = html.slice(html.indexOf('function voiceFeatures('), html.indexOf('function createSpeechGate('))
const { voiceFeatures, createSpeakerFilter } = vm.runInNewContext(featuresSource + ';({voiceFeatures,createSpeakerFilter})')

function vowelFrames(fundamental, formants, gain = 1) {
  return Array.from({ length: 12 }, (_, n) => {
    const hz = fundamental * (1 + .035 * Math.sin(n))
    const signal = new Float32Array(1024)
    for (let k = 1; k * hz < 3800; k++) {
      const harmonic = k * hz
      const resonance = formants.reduce((sum, f) =>
        sum + Math.exp(-.5 * ((harmonic - f) / 100) ** 2), 0)
      for (let j = 0; j < signal.length; j++)
        signal[j] += gain * (.22 + resonance) / k * Math.sin(harmonic * j * 2 * Math.PI / 16000)
    }
    for (let j = 0; j < signal.length; j++) signal[j] *= .65 + .3 * Math.sin(2 * Math.PI * j / 1024)
    return signal
  })
}
const vowels = (...args) => vowelFrames(...args).map(frame => voiceFeatures(frame, 16000)).filter(Boolean)

test('首问音色保持到关麦，忽略音量差异，拒绝异音色和混合发言', () => {
  const owner = vowels(165, [600, 1600, 2550])
  const quieter = vowels(171, [630, 1580, 2480], .18)
  const guest = vowels(245, [840, 1950, 3100])
  const differentEnvelope = vowels(165, [330, 740, 2000])
  const filter = createSpeakerFilter()
  assert.equal(filter.accepts([]), false)
  assert.equal(filter.lock(), false)
  assert.equal(filter.accepts(owner), true)
  filter.remember(owner)
  assert(filter.lock())
  assert(filter.accepts(quieter))
  assert.equal(filter.accepts(guest), false)
  assert.equal(filter.accepts(differentEnvelope), false)
  assert.equal(filter.accepts([...owner, ...guest]), false)
  filter.remember(guest)
  assert.equal(filter.accepts(guest), false)
  assert(createSpeakerFilter().accepts(guest))
  assert.equal(voiceFeatures(new Float32Array(1024), 16000), undefined)
})

for (const mode of ['browser', 'cloud']) test(mode + ' 连续对话在提交文字前核对音色', async () => {
  const timers = new Set(), transcripts = [], errors = []
  let context, processor, recognition, finalCount = 0, uploads = 0, answers = []
  const node = () => ({ connect() { return this } })
  class AudioContext {
    constructor() { context = this; this.currentTime = 0; this.sampleRate = 16000 }
    async resume() {}
    async close() {}
    createMediaStreamSource() { return node() }
    createBiquadFilter() { return Object.assign(node(), { frequency: {}, Q: {} }) }
    createGain() { return Object.assign(node(), { gain: {} }) }
    createScriptProcessor() { processor = node(); return processor }
  }
  class Recognition {
    constructor() { recognition = this }
    start() { this.onstart() }
    abort() {}
    stop() { this.onend() }
  }
  const globals = {
    navigator: { userAgent: mode === 'cloud' ? 'Edg/130' : 'Android', mediaDevices: { getUserMedia() {} } },
    AudioContext, SpeechRecognition: Recognition, Blob, AbortController, console, addEventListener() {},
    setTimeout(fn, ms) { const id = setTimeout(fn, ms); timers.add(id); return id }, clearTimeout,
    xiaoluSettings: { onRecognized: () => true }
  }
  globals.window = globals
  const start = html.lastIndexOf('(() => {', html.indexOf('  const messages = {\n    \'not-allowed\''))
  const end = html.indexOf('\n})();', html.indexOf('window.createXiaoluRecognizer =')) + 6
  vm.runInNewContext(html.slice(start, end), globals)
  globals.xiaoluAudioAccess = { acquire: async () => ({ getAudioTracks: () => [{ addEventListener() {} }] }), release() {} }
  const engine = globals.createXiaoluRecognizer({
    continuous: true, canTranscribe: () => mode === 'cloud',
    transcribe: async () => { uploads++; return answers.shift() },
    onText: value => transcripts.push(value), onNotice() {}, onActivity() {}, onReady() {}, onPending() {},
    onError: value => errors.push(value)
  })
  async function utter(frames, text) {
    for (const frame of [...frames, ...Array(9).fill(new Float32Array(1024))]) {
      context.currentTime += .064
      processor.onaudioprocess({ inputBuffer: { getChannelData: () => frame } })
    }
    if (mode === 'browser') {
      const result = Object.assign([{ transcript: text }], { isFinal: true })
      const results = Array(++finalCount).fill(result)
      recognition.onresult({ resultIndex: finalCount - 1, results })
    }
    await new Promise(r => setImmediate(r))
  }
  try {
    engine.start()
    await new Promise(r => setImmediate(r))
    answers = ['第一问', '追问']
    await utter(vowelFrames(165, [600, 1600, 2550]), '第一问')
    assert.equal(transcripts.at(-1), '第一问')
    assert(engine.lockSpeaker())
    engine.reset()
    finalCount = 0
    if (mode === 'browser') await new Promise(r => setTimeout(r, 150))
    await utter(vowelFrames(245, [840, 1950, 3100]), '其他人的问题')
    assert.deepEqual(transcripts, ['第一问'])
    await utter(vowelFrames(171, [630, 1580, 2480], .55), '追问')
    assert.deepEqual(transcripts, ['第一问', '追问'])
    assert.equal(await engine.finish(), '追问')
    engine.clearSpeaker()
    assert.equal(engine.lockSpeaker(), false)
    assert.equal(uploads, mode === 'cloud' ? 2 : 0)
    assert.deepEqual(errors, [])
  } finally { engine.close(); for (const id of timers) clearTimeout(id) }
})
