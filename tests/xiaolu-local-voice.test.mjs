import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const page = readFileSync(new URL('../循图问电-动态助手.html', import.meta.url), 'utf8')
const [, payload, engine] = /id="xiaolu-local-voice-data" type="application\/json">([^<]+)<\/script>\s*<script>([\s\S]*?)<\/script>/.exec(page)
const bank = JSON.parse(payload)

test('every single-character and contextual reading has a bundled recording', () => {
  for (const sound of [...Object.keys(bank.chars), ...Object.values(bank.words).flatMap(word => word.split(' '))]) {
    assert.ok(bank.index[sound]?.[1] > 0, sound)
  }
  assert.ok(Object.keys(bank.index).length > 2000)
  assert.ok(Buffer.from(bank.audio, 'base64').length > 1000000)
})

function player() {
  const clips = [], sources = []
  let decoded
  class AudioContext {
    state = 'running'
    currentTime = 0
    createBuffer(_channels, length) { return { getChannelData: () => new Float32Array(length) } }
    createBufferSource() {
      const source = {connect() {}, disconnect() {}, stop() { this.stopped = true }, start() { sources.push(this) }}
      return source
    }
  }
  class OfflineAudioContext {
    decodeAudioData() {
      return new Promise(resolve => { decoded = () => resolve({getChannelData: () => ({
        subarray(start) { clips.push(start); return [] }
      })}) })
    }
  }
  const window = {AudioContext, OfflineAudioContext}
  vm.runInNewContext(engine, {window, OfflineAudioContext, atob, Uint8Array, document: {
    getElementById: () => ({textContent:payload})
  }})
  return {voice:window.xiaoluVoice, clips, sources, decode: () => decoded()}
}

test('cancel while decoding discards the first reply and pauses only the current one', async () => {
  const {voice, clips, sources, decode} = player()
  const errors = []
  let ended = 0
  voice.speak({text:'应该丢弃。', onend:() => assert.fail('stale reply'), onerror:e => errors.push(e)})
  voice.cancel()
  voice.speak({text:'0.25 A', onend:() => ended++, onerror:e => errors.push(e)})
  voice.pause()
  decode()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(errors, [])
  assert.deepEqual(clips, ['ling2','dian3','er4','wu3','an1'].map(sound => bank.index[sound][0]))
  assert.equal(sources.length, 0)
  voice.resume()
  assert.equal(sources.length, 1)
  const lateEnd = sources[0].onended
  voice.pause()
  assert.equal(sources[0].stopped, true)
  lateEnd()
  assert.equal(ended, 0)
  voice.resume()
  sources[1].onended()
  assert.equal(ended, 1)
})
