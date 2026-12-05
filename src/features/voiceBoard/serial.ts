import { VoiceFrameDecoder, VOICE_PROTOCOL, type BoardEvent } from './protocol.js'

type SerialPort = {
  readable: ReadableStream<Uint8Array> | null
  writable: WritableStream<Uint8Array> | null
  open: (options: { baudRate: number }) => Promise<void>
  setSignals?: (signals: { dataTerminalReady: boolean; requestToSend: boolean }) => Promise<void>
  close: () => Promise<void>
}
type SerialAccess = { requestPort: () => Promise<SerialPort> }
export type BoardConnection = { send: (value: object) => Promise<void>; close: () => Promise<void> }

function serialAccess() {
  return (navigator as Navigator & { serial?: SerialAccess }).serial
}
export function voiceBoardSupported() {
  return window.isSecureContext && Boolean(serialAccess())
}

export async function connectVoiceBoard(
  onEvent: (event: BoardEvent) => void,
  onLost: (message: string) => void
): Promise<BoardConnection> {
  const access = serialAccess()
  if (!window.isSecureContext || !access) {
    throw new Error('请使用电脑上的 Chrome 或 Edge，并通过 HTTPS 或 localhost 打开网页。')
  }
  const port = await access.requestPort()
  try {
    await port.open({ baudRate: 115200 })
    await port.setSignals?.({ dataTerminalReady: true, requestToSend: false })
  } catch (error) {
    await port.close().catch(() => {})
    throw error
  }
  const reader = port.readable?.getReader()
  const writer = port.writable?.getWriter()
  if (!reader || !writer) {
    reader?.releaseLock()
    writer?.releaseLock()
    await port.close()
    throw new Error('无法打开语音板，请先关闭占用串口的软件。')
  }
  let closed = false
  let greeted = false
  let writes: Promise<void> = Promise.resolve()
  const decoder = new VoiceFrameDecoder((event) => {
    if (event.type === 'hello') {
      greeted = true
      clearTimeout(handshake)
    } else if (!greeted) {
      throw new Error('语音板尚未完成连接，请检查配套固件。')
    }
    onEvent(event)
  })
  const release = async () => {
    await writer.abort().catch(() => {})
    await writes.catch(() => {})
    writer.releaseLock()
    await port.close().catch(() => {})
  }
  const read = async () => {
    let failure = '语音板已断开，请重新连接。'
    try {
      while (!closed) {
        const { value, done } = await reader.read()
        if (done) {
          decoder.finish()
          break
        }
        decoder.push(value)
      }
    } catch (error) {
      failure =
        error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
          ? error.message
          : '语音板连接已中断，请重新连接。'
    } finally {
      reader.releaseLock()
      clearTimeout(handshake)
      if (!closed) {
        closed = true
        onLost(failure)
        await release()
      }
    }
  }
  const handshake = setTimeout(() => {
    onLost('语音板未响应，请烧录配套固件后重新连接。')
    void connection.close()
  }, 8000)
  const reading = read()
  const connection: BoardConnection = {
    send(value) {
      if (closed) {
        return Promise.reject(new Error('语音板已断开。'))
      }
      writes = writes.then(() =>
        writer.write(new TextEncoder().encode(JSON.stringify(value) + '\n'))
      )
      return writes
    },
    async close() {
      if (closed) {
        return
      }
      closed = true
      clearTimeout(handshake)
      await reader.cancel().catch(() => {})
      await reading
      await release()
    },
  }
  try {
    await connection.send({ type: 'hello', protocol: VOICE_PROTOCOL })
  } catch (error) {
    await connection.close()
    throw error
  }
  return connection
}
