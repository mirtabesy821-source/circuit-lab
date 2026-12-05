import { useEffect, useRef, useState } from 'react'
import { Modal } from '../../components/base/Modal.js'
import { openSettings } from '../../components/settings/settingsDialogState.js'
import { transcribe } from '../../services/api/speech.js'
import { ApiError } from '../../services/api/client.js'
import { saveCanvasEdit, sendVoiceCommand, useChatStore } from '../../services/chat/store.js'
import { isProviderReady, useSettings } from '../../services/settings.js'
import { getSessionCanvas } from '../experiment/sessionCanvas.js'
import { translate } from '../../i18n/index.js'
import type { Piece, Workspace } from '../experiment/editorGraph.js'
import { voiceCandidates } from './command.js'
import { connectVoiceBoard, disconnectVoiceBoard, voiceBoardSupported, type BoardConnection } from './serial.js'
import type { BoardEvent } from './protocol.js'
import styles from './VoiceBoard.module.css'

type Phase = 'recording' | 'transcribing' | 'select' | 'applying'
type Operation = {
  id: string
  sessionId: string | null
  before?: Workspace
  phase: Phase
  controller: AbortController
  timer: ReturnType<typeof setTimeout>
}
type Undo = Awaited<ReturnType<typeof sendVoiceCommand>> & { utteranceId: string }
function snapshot() {
  const state = useChatStore.getState()
  const session = state.activeId ? state.sessionCache[state.activeId] : undefined
  return {
    sessionId: state.activeId,
    workspace: session ? getSessionCanvas(session, translate).drawing?.workspace : undefined,
  }
}

export function VoiceBoard({ onOpenChat }: { onOpenChat: () => void }) {
  const [open, setOpen] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [connected, setConnected] = useState(false)
  const [phase, setPhase] = useState<Phase>()
  const [message, setMessage] = useState('连接后，按住板上的录音按钮说话，松开即可改图。')
  const [transcript, setTranscript] = useState('')
  const [choices, setChoices] = useState<Piece[]>([])
  const [undo, setUndo] = useState<Undo>()
  const connection = useRef<BoardConnection>()
  const operation = useRef<Operation>()
  const ready = useRef(false)
  const seen = useRef(new Set<string>())
  const mounted = useRef(true)
  const generation = useRef(0)
  // Refresh the undo guard when the canvas changes outside this panel.
  useChatStore((state) => state.sessionCache)
  const activeId = useChatStore((state) => state.activeId)
  const supported = voiceBoardSupported()
  const current = snapshot()
  const canUndo = Boolean(
    undo && !phase && current.sessionId === undo.sessionId && current.workspace === undo.after
  )

  const report = (state: string, text: string, id = operation.current?.id ?? '') => {
    setMessage(text)
    const port = connection.current
    if (port) {
      void port.send({ type: 'status', id, state, message: text.slice(0, 160) }).catch(() => {
        if (connection.current === port) {
          lose('语音板状态发送失败，请重新连接。')
        }
      })
    }
  }
  const cancel = (text = '本次操作已取消，原电路已保留。') => {
    const pending = operation.current
    operation.current = undefined
    if (pending) {
      clearTimeout(pending.timer)
      pending.controller.abort()
      report('error', text, pending.id)
    }
    setPhase(undefined)
    setChoices([])
  }
  const lose = (text: string) => {
    ready.current = false
    connection.current = undefined
    setConnected(false)
    setConnecting(false)
    cancel(text)
    setMessage(text)
  }

  const apply = async (text: string, target?: Piece) => {
    const op = operation.current
    if (!op) {
      return
    }
    try {
      const context = snapshot()
      if (context.sessionId !== op.sessionId || context.workspace !== op.before) {
        throw new Error('画布已更新，请按当前电路重新说一次。')
      }
      op.phase = 'applying'
      setPhase('applying')
      setChoices([])
      report('applying', '正在修改当前电路…')
      const command = target
        ? `${text}\n本句指代的元件已由学生选择：${target.id}（${target.name}）。`
        : text
      const task = sendVoiceCommand(op.sessionId, command, op.before, op.controller.signal)
      // A first voice command can create its own session synchronously.
      op.sessionId = useChatStore.getState().activeId
      const result = await task
      if (mounted.current) {
        setUndo({ ...result, utteranceId: op.id })
      }
      if (operation.current !== op || op.controller.signal.aborted) {
        if (mounted.current && snapshot().workspace === result.after) {
          setMessage('改图已在取消前完成，可撤销整句改动。')
        }
        return
      }
      clearTimeout(op.timer)
      report('done', '改图完成。高亮处是本次改动，可一键撤销。')
      operation.current = undefined
      setPhase(undefined)
    } catch (error) {
      if (operation.current === op) {
        cancel(error instanceof Error ? error.message : '改图失败，请重试。')
      }
    }
  }

  const receive = async (event: BoardEvent) => {
    if (event.type === 'hello') {
      ready.current = true
      setConnecting(false)
      setConnected(true)
      setMessage('语音板已连接。按住录音按钮说话，松开自动改图。')
      return
    }
    if (event.type === 'recording') {
      if (seen.current.has(event.id)) {
        return
      }
      if (seen.current.size >= 1024) {
        report('error', '请断开后重新连接语音板。', event.id)
        return
      }
      seen.current.add(event.id)
      if (operation.current) {
        report('busy', '请先完成或取消上一句指令。', event.id)
        return
      }
      const state = useChatStore.getState()
      if (
        !ready.current ||
        !state.ready ||
        state.importingHistory ||
        (state.activeId && state.streaming[state.activeId])
      ) {
        report('error', '请等待当前操作完成后重新录音。', event.id)
        return
      }
      if (useSettings.getState().provider !== 'deepseek' || !isProviderReady()) {
        report('error', '请先在设置中配置 DeepSeek 语音与改图服务。', event.id)
        setOpen(true)
        return
      }
      const context = snapshot()
      operation.current = {
        id: event.id,
        sessionId: context.sessionId,
        before: context.workspace,
        phase: 'recording',
        controller: new AbortController(),
        timer: setTimeout(() => cancel('本次操作超时，请重新说一次。'), 180000),
      }
      setTranscript('')
      setChoices([])
      setPhase('recording')
      report('recording', '正在录音，松开按钮后自动识别。')
      return
    }
    const op = operation.current
    if (!op || event.id !== op.id) {
      return
    }
    if (event.type === 'cancel') {
      cancel()
      return
    }
    if (op.phase !== 'recording') {
      return
    }
    op.phase = 'transcribing'
    setPhase('transcribing')
    report('transcribing', '正在识别语音…')
    try {
      const text = (
        await transcribe(useSettings.getState().apiKey ?? '', event.audio, op.controller.signal)
      ).trim()
      if (operation.current !== op || op.controller.signal.aborted) {
        return
      }
      if (!text) {
        throw new Error('没有识别到文字，请再说一次。')
      }
      setTranscript(text)
      const context = snapshot()
      if (context.sessionId !== op.sessionId || context.workspace !== op.before) {
        throw new Error('画布已更新，请按当前电路重新说一次。')
      }
      const candidates = op.before ? voiceCandidates(text, op.before) : []
      if (candidates.length) {
        op.phase = 'select'
        setPhase('select')
        setChoices(candidates)
        setOpen(true)
        report(
          'select',
          candidates.every((p) => p.kind === 'lamp')
            ? '请先选择要修改的灯泡。'
            : '请先选择要修改的元件。'
        )
      } else {
        await apply(text)
      }
    } catch (error) {
      if (operation.current === op) {
        cancel(
          error instanceof ApiError
            ? '语音识别失败，请检查语音服务后重试。'
            : error instanceof Error
              ? error.message
              : '语音识别失败，请重试。'
        )
      }
    }
  }
  const receiveRef = useRef(receive)
  receiveRef.current = receive
  const cancelRef = useRef(cancel)
  cancelRef.current = cancel

  const connect = async () => {
    const attempt = ++generation.current
    seen.current.clear()
    setConnecting(true)
    setMessage('请选择 USB 语音板，等待设备响应…')
    try {
      const port = await connectVoiceBoard(
        (event) => {
          if (mounted.current && generation.current === attempt) {
            void receiveRef.current(event)
          }
        },
        (text) => {
          if (mounted.current && generation.current === attempt) {
            generation.current++
            lose(text)
          }
        }
      )
      if (!mounted.current || generation.current !== attempt) {
        await disconnectVoiceBoard(port)
        return
      }
      connection.current = port
    } catch (error) {
      if (mounted.current && generation.current === attempt) {
        setConnecting(false)
        setMessage(
          error instanceof DOMException && error.name === 'NotFoundError'
            ? '未选择设备。准备好后可重新连接。'
            : '连接失败，请关闭串口监视器并检查配套固件。'
        )
      }
    }
  }
  const disconnect = async () => {
    const attempt = ++generation.current
    const port = connection.current
    lose('语音板已断开。')
    if (port) {
      await disconnectVoiceBoard(port, text => {
        if (mounted.current && generation.current === attempt) {
          setMessage(text)
        }
      })
    }
  }
  useEffect(() => {
    mounted.current = true
    const invalidate = () => {
      generation.current += 1
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      const op = operation.current
      if (
        op &&
        (state.importingHistory ||
          (op.sessionId !== null && state.activeId !== op.sessionId) ||
          (op.phase !== 'applying' &&
            (state.activeId !== op.sessionId || snapshot().workspace !== op.before)))
      ) {
        cancelRef.current('会话或画布已变化，本次语音已取消。')
      }
    })
    const settings = useSettings.subscribe((state, previous) => {
      if (state.provider !== previous.provider || state.apiKey !== previous.apiKey) {
        cancelRef.current('语音服务已变化，请重新说一次。')
      }
    })
    return () => {
      mounted.current = false
      invalidate()
      unsubscribe()
      settings()
      const op = operation.current
      if (op) {
        clearTimeout(op.timer)
        op.controller.abort()
      }
      const port = connection.current
      connection.current = undefined
      if (port) {
        void disconnectVoiceBoard(port)
      }
    }
  }, [])

  return (
    <>
      <button
        type="button"
        className={styles.entry}
        onClick={() => setOpen(true)}
        aria-label="连接语音板"
      >
        <span aria-hidden="true">♬</span>
        <span>{connected ? (phase ? '语音处理中' : '语音板已连接') : '连接语音板'}</span>
      </button>
      {open && (
        <Modal title="USB 语音板" closable onClose={() => setOpen(false)} className={styles.panel}>
          <p className={styles.intro}>按住板上的录音按钮说话，松开后直接修改当前电路。</p>
          <div className={styles.status} role="status" aria-live="polite">
            {message}
          </div>
          {!supported && (
            <p role="alert">请用电脑上的 Chrome 或 Edge，通过 HTTPS 或 localhost 打开此页。</p>
          )}
          <div className={styles.actions}>
            {connected || connecting ? (
              <button
                type="button"
                onClick={() => {
                  void disconnect()
                }}
              >
                断开连接
              </button>
            ) : (
              <button
                type="button"
                disabled={!supported}
                onClick={() => {
                  void connect()
                }}
              >
                连接 USB 语音板
              </button>
            )}
            {phase && (
              <button type="button" onClick={() => cancel()}>
                取消本次语音
              </button>
            )}
            <button type="button" onClick={() => openSettings('data')}>
              语音服务设置
            </button>
          </div>
          {transcript && (
            <div className={styles.transcript}>
              <strong>刚才听到</strong>
              <p>{transcript}</p>
            </div>
          )}
          {choices.length > 0 && (
            <fieldset className={styles.choices}>
              <legend>你指的是哪一个？</legend>
              {choices.map((part) => (
                <button
                  type="button"
                  key={part.id}
                  onClick={() => {
                    void apply(transcript, part)
                  }}
                >
                  选择{part.name} {part.id}
                </button>
              ))}
            </fieldset>
          )}
          {undo && (
            <div className={styles.undo}>
              <button
                type="button"
                disabled={!canUndo}
                onClick={() => {
                  if (!canUndo || activeId !== undo.sessionId) {
                    return
                  }
                  try {
                    saveCanvasEdit(
                      undo.sessionId,
                      { ...undo.before, version: undo.after.version + 1 },
                      undo.after
                    )
                    setUndo(undefined)
                    report('done', '已撤销整句语音的全部改动。', undo.utteranceId)
                  } catch {
                    setMessage('画布已有新操作，未执行撤销。')
                  }
                }}
              >
                撤销整句改动
              </button>
              {!canUndo && !phase && <p>画布已有其他操作，已保留当前修改。</p>}
            </div>
          )}
          <button
            type="button"
            className={styles.explanation}
            onClick={() => {
              setOpen(false)
              onOpenChat()
            }}
          >
            查看 AI 说明
          </button>
          <p className={styles.note}>
            每句最多 30 秒。目标不明确时先选择元件；改图完成后，高亮处显示本次变化。
          </p>
        </Modal>
      )}
    </>
  )
}
