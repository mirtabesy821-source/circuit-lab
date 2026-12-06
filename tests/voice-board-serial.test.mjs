import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const root = new URL('../src/features/voiceBoard/', import.meta.url).href
const hook = registerHooks({ resolve(id, context, next) {
  return next(context.parentURL?.startsWith(root) && id === './protocol.js' ? './protocol.ts' : id, context)
} })
const { connectVoiceBoard, disconnectVoiceBoard } = await import('../src/features/voiceBoard/serial.ts')
hook.deregister()

function board(onWrite = () => {}) {
  let input
  const sent = []
  const port = {
    closed: 0,
    readable: new ReadableStream({ start(controller) { input = controller } }),
    writable: new WritableStream({ write(bytes) {
      const frame = JSON.parse(new TextDecoder().decode(bytes))
      sent.push(frame.type)
      onWrite(frame, input)
      if (frame.type === 'hello') {
        input.enqueue(new TextEncoder().encode('{"type":"hello","protocol":1}\n'))
      }
    } }),
    async open() {},
    async close() {
      assert.equal(port.readable.locked, false)
      assert.equal(port.writable.locked, false)
      port.closed++
    },
  }
  return { port, sent }
}

function choosePorts(t, ...ports) {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const previousSerial = Object.getOwnPropertyDescriptor(navigator, 'serial')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { isSecureContext: true } })
  Object.defineProperty(navigator, 'serial', { configurable: true, value: { requestPort: async () => {
    assert.ok(ports.length, 'unexpected connection attempt')
    return ports.shift()
  } } })
  t.after(() => {
    if (previousWindow) { Object.defineProperty(globalThis, 'window', previousWindow) }
    else { delete globalThis.window }
    if (previousSerial) { Object.defineProperty(navigator, 'serial', previousSerial) }
    else { delete navigator.serial }
  })
}

test('failed status write closes an otherwise readable board, notifies once and allows reconnect', { timeout: 2000 }, async t => {
  const first = board(frame => {
    if (frame.type === 'status') { throw new Error('USB write failed') }
  })
  const next = board()
  choosePorts(t, first.port, next.port)
  const losses = []
  const activeRecording = new AbortController()
  const onLost = message => { losses.push(message); activeRecording.abort() }
  const events = []
  const connection = await connectVoiceBoard(event => events.push(event.type), onLost)
  t.after(() => connection.close())
  const statuses = ['transcribing', 'done'].map(state => connection.send({ type: 'status', state }))
  const results = await Promise.allSettled(statuses)
  assert.ok(results.every(result => result.status === 'rejected'))
  assert.equal(losses.length, 1)
  assert.equal(activeRecording.signal.aborted, true)
  assert.deepEqual(first.sent, ['hello', 'status'])
  await connection.close()
  assert.equal(first.port.closed, 1)
  await assert.rejects(connection.send({ type: 'status' }), /断开/)
  const reconnected = await connectVoiceBoard(event => events.push(event.type), onLost)
  await reconnected.send({ type: 'status', state: 'done' })
  await Promise.all([reconnected.close(), reconnected.close()])
  assert.deepEqual(events, ['hello', 'hello'])
  assert.deepEqual(next.sent, ['hello', 'status'])
  assert.equal(next.port.closed, 1)
  assert.equal(losses.length, 1)
})

test('failed handshake write rejects the connection and releases both streams', { timeout: 2000 }, async t => {
  const { port } = board(() => { throw new Error('USB write failed') })
  choosePorts(t, port)
  await assert.rejects(connectVoiceBoard(assert.fail, assert.fail), /USB write failed/)
  assert.equal(port.closed, 1)
  assert.equal(port.readable.locked, false)
  assert.equal(port.writable.locked, false)
})

test('read and write failures from the same unplug cause a single teardown', { timeout: 2000 }, async t => {
  const { port } = board((frame, input) => {
    if (frame.type === 'status') {
      input.error(new Error('USB unplugged during read'))
      throw new Error('USB unplugged during write')
    }
  })
  choosePorts(t, port)
  const losses = []
  const connection = await connectVoiceBoard(() => {}, message => losses.push(message))
  await assert.rejects(connection.send({ type: 'status' }))
  await connection.close()
  assert.equal(losses.length, 1)
  assert.equal(port.closed, 1)
})

test('an explicit close error reaches the panel and remains diagnosable after unmount', async t => {
  const failure = new Error('device did not release the port')
  const log = t.mock.method(console, 'error', () => {})
  const ports = [board().port, board().port]
  for (const port of ports) {
    port.close = async () => { throw failure }
  }
  choosePorts(t, ...ports)
  const notices = []
  const manual = await connectVoiceBoard(() => {}, assert.fail)
  await disconnectVoiceBoard(manual, message => notices.push(message))
  const unmounted = await connectVoiceBoard(() => {}, assert.fail)
  await disconnectVoiceBoard(unmounted)
  assert.equal(notices.length, 1)
  assert.match(notices[0], /串口/)
  assert.deepEqual(log.mock.calls.map(call => call.arguments[1]), [failure, failure])
  for (const port of ports) {
    assert.equal(port.readable.locked, false)
    assert.equal(port.writable.locked, false)
  }
})
