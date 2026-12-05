import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const root = new URL('../src/', import.meta.url).href
const hook = registerHooks({ resolve(id, context, next) {
  return next(context.parentURL?.startsWith(root) && id.startsWith('.') && id.endsWith('.js') ? id.slice(0, -3) + '.ts' : id, context)
} })
const { VoiceFrameDecoder, MAX_PCM_BYTES } = await import('../src/features/voiceBoard/protocol.ts')
const { voiceCandidates, finishVoiceWorkspace } = await import('../src/features/voiceBoard/command.ts')
const { applyEdits, emptyWorkspace, editGraph } = await import('../src/features/experiment/editorGraph.ts')
hook.deregister()
const line = value => Buffer.from(JSON.stringify(value) + '\n')
const audioHeader = bytes => ({ type: 'audio', id: 'utt-1', bytes, sampleRate: 16000, format: 'pcm_s16le' })

test('USB frames survive every byte boundary and PCM containing newline / JSON bytes', async () => {
  const events = []
  const pcm = Buffer.from([10, 0, 123, 10, 255, 127, 0, 128])
  const data = Buffer.concat([line({ type: 'hello', protocol: 1 }), line({ type: 'recording', id: 'utt-1' }), line(audioHeader(pcm.length)), pcm, line({ type: 'cancel', id: 'utt-1' })])
  const decoder = new VoiceFrameDecoder(event => events.push(event))
  for (const byte of data) { decoder.push(Buffer.from([byte])) }
  decoder.finish()
  assert.deepEqual(events.map(e => e.type), ['hello', 'recording', 'audio', 'cancel'])
  const wav = Buffer.from(await events[2].audio.arrayBuffer())
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(40), pcm.length)
  assert.deepEqual(wav.subarray(44), pcm)
})

test('oversized, odd, incompatible and truncated audio never reaches ASR', () => {
  for (const header of [audioHeader(MAX_PCM_BYTES + 2), audioHeader(3), { ...audioHeader(4), sampleRate: 48000 }, { ...audioHeader(4), bytes: -2 }]) {
    assert.throws(() => new VoiceFrameDecoder(() => assert.fail('invalid frame delivered')).push(line(header)))
  }
  const decoder = new VoiceFrameDecoder(() => assert.fail('truncated audio delivered'))
  decoder.push(Buffer.concat([line(audioHeader(4)), Buffer.from([0, 1])]))
  assert.throws(() => decoder.finish(), /中断/)
  assert.throws(() => new VoiceFrameDecoder(() => {}).push(Buffer.alloc(1025, 65)), /过长/)
})

function lamps() {
  const base = emptyWorkspace()
  return editGraph(base, 0, applyEdits(base.graphs[0], [
    { op: 'add', kind: 'lamp', id: 'L1', x: 104, y: 95 },
    { op: 'add', kind: 'lamp', id: 'L2', x: 234, y: 95 },
  ]))
}
test('ambiguous singular lamp commands require selection, while explicit IDs and plural commands do not', () => {
  const workspace = lamps()
  assert.deepEqual(voiceCandidates('把这个灯泡取下来', workspace).map(p => p.id), ['L1', 'L2'])
  assert.deepEqual(voiceCandidates('把灯泡拆掉', workspace).map(p => p.id), ['L1', 'L2'])
  for (const text of ['把 L1 取下来', '把Ｌ１取下来', '取下所有灯泡', '添加一个灯泡']) {
    assert.deepEqual(voiceCandidates(text, workspace), [], text)
  }
  assert.equal(voiceCandidates('取下 L10 这个灯泡', workspace).length, 2)
})

test('all edits in one voice transaction are highlighted against the original circuit', () => {
  const before = lamps()
  let after = editGraph(before, 0, applyEdits(before.graphs[0], [{ op: 'set', id: 'L1', closed: false }]))
  after = editGraph(after, 0, applyEdits(after.graphs[0], [{ op: 'set', id: 'L2', closed: false }]))
  const result = finishVoiceWorkspace(before, after)
  assert.deepEqual(result.graphs[0].changes.parts.sort(), ['L1', 'L2'])
  assert.equal(before.graphs[0].parts.every(p => p.closed), true)
})

test('voice transaction refuses hidden edits to other diagrams or a replacement worksheet', () => {
  const base = lamps()
  const before = { ...base, graphs: [base.graphs[0], { ...base.graphs[0], title: '第二图' }] }
  assert.throws(() => finishVoiceWorkspace(before, { ...before, active: 1 }), /当前电路/)
  assert.throws(() => finishVoiceWorkspace(before, { ...before, graphs: [before.graphs[0]] }), /当前电路/)
  assert.throws(() => finishVoiceWorkspace(before, { ...before, graphs: [before.graphs[0], { ...before.graphs[1], title: '不该改' }] }), /当前电路/)
})

test('a no-op cannot report success by only clearing an old highlight', () => {
  const before = lamps()
  const after = { ...before, graphs: before.graphs.map(g => ({ ...g, changes: undefined })) }
  assert.throws(() => finishVoiceWorkspace(before, after), /没有改变/)
})
