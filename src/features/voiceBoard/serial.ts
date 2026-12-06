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

export async function disconnectVoiceBoard(port: BoardConnection, notify?: (message: string) => void) {
  try {
    await port.close()
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('[voice-board] 释放 USB 串口失败', error)
    notify?.('未能释放 USB 串口，请重新插拔语音板后再连接。')
  }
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
  let closing: Promise<void> | undefined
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
  const close = (failure?: string): Promise<void> => {
    if (!closing) {
      clearTimeout(handshake)
      closing = (async () => {
        // Either stream may already be in the errored state, including on physical unplug.
        await Promise.allSettled([reader.cancel(), writer.abort()])
        await reading
        writer.releaseLock()
        try {
          await port.close()
        } catch (error) {
          if (!failure) {
            throw error
          }
        }
      })()
      if (failure) {
        onLost(failure)
      }
    }
    return closing
  }
  const read = async () => {
    try {
      while (!closing) {
        const { value, done } = await reader.read()
        if (closing) {
          break
        }
        if (done) {
          decoder.finish()
          void close('语音板已断开，请重新连接。')
          break
        }
        decoder.push(value)
      }
    } catch (error) {
      if (!closing) {
        void close(
          error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
            ? error.message
            : '语音板连接已中断，请重新连接。'
        )
      }
    } finally {
      reader.releaseLock()
    }
  }
  const handshake = setTimeout(() => {
    void close('语音板未响应，请烧录配套固件后重新连接。')
  }, 8000)
  const reading = read()
  const write = (value: object) => writer.write(new TextEncoder().encode(JSON.stringify(value) + '\n'))
  const connection: BoardConnection = {
    async send(value) {
      if (closing) {
        throw new Error('语音板已断开。')
      }
      writes = writes.then(() => write(value))
      try {
        await writes
      } catch (error) {
        await close('语音板状态发送失败，请重新连接。')
        throw error
      }
    },
    close: () => close(),
  }
  try {
    await write({ type: 'hello', protocol: VOICE_PROTOCOL })
    if (closing) {
      throw new Error('语音板已断开。')
    }
  } catch (error) {
    await connection.close()
    throw error
  }
  return connection
}
