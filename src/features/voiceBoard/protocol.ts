export const VOICE_PROTOCOL = 1
export const MAX_PCM_BYTES = 16000 * 2 * 30
export type BoardEvent =
  | { type: 'hello' }
  | { type: 'recording'; id: string }
  | { type: 'cancel'; id: string }
  | { type: 'audio'; id: string; audio: Blob }

/** USB chunks may split a JSON header, PCM sample, or several complete frames. */
export class VoiceFrameDecoder {
  private line: number[] = []
  private payload?: { id: string; bytes: Uint8Array<ArrayBuffer>; offset: number }
  private emit: (event: BoardEvent) => void
  constructor(emit: (event: BoardEvent) => void) {
    this.emit = emit
  }

  push(chunk: Uint8Array) {
    let offset = 0
    while (offset < chunk.length) {
      if (this.payload) {
        const p = this.payload
        const count = Math.min(p.bytes.length - p.offset, chunk.length - offset)
        p.bytes.set(chunk.subarray(offset, offset + count), p.offset)
        p.offset += count
        offset += count
        if (p.offset === p.bytes.length) {
          this.payload = undefined
          this.emit({ type: 'audio', id: p.id, audio: pcmWav(p.bytes) })
        }
      } else {
        const byte = chunk[offset++]
        if (byte === 10) {
          const line = new TextDecoder('utf-8', { fatal: true })
            .decode(new Uint8Array(this.line))
            .trim()
          this.line = []
          if (line) {
            this.header(line)
          }
        } else {
          this.line.push(byte)
          if (this.line.length > 1024) {
            throw new Error('语音板数据头过长，请检查固件。')
          }
        }
      }
    }
  }

  finish() {
    if (this.payload || this.line.length) {
      throw new Error('录音传输中断，请重新连接后再说一次。')
    }
  }

  private header(line: string) {
    const value: unknown = JSON.parse(line)
    if (!value || typeof value !== 'object' || !('type' in value)) {
      throw new Error('语音板协议无效。')
    }
    if (value.type === 'hello' && 'protocol' in value && value.protocol === VOICE_PROTOCOL) {
      this.emit({ type: 'hello' })
      return
    }
    if (!('id' in value) || typeof value.id !== 'string' || !/^[\w-]{1,64}$/.test(value.id)) {
      throw new Error('语音板录音编号无效。')
    }
    if (value.type === 'recording' || value.type === 'cancel') {
      this.emit({ type: value.type, id: value.id })
    } else if (
      value.type === 'audio' &&
      'bytes' in value &&
      typeof value.bytes === 'number' &&
      Number.isSafeInteger(value.bytes) &&
      value.bytes > 0 &&
      value.bytes <= MAX_PCM_BYTES &&
      value.bytes % 2 === 0 &&
      'sampleRate' in value &&
      value.sampleRate === 16000 &&
      'format' in value &&
      value.format === 'pcm_s16le'
    ) {
      this.payload = { id: value.id, bytes: new Uint8Array(value.bytes), offset: 0 }
    } else {
      throw new Error('请使用配套固件：单声道 16kHz PCM，最长 30 秒。')
    }
  }
}

export function pcmWav(pcm: Uint8Array<ArrayBuffer>) {
  const header = new ArrayBuffer(44)
  const view = new DataView(header)
  const text = (at: number, value: string) =>
    [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  text(8, 'WAVE')
  text(12, 'fmt ')
  text(36, 'data')
  view.setUint32(4, 36 + pcm.length, true)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  view.setUint32(40, pcm.length, true)
  return new Blob([header, pcm], { type: 'audio/wav' })
}
