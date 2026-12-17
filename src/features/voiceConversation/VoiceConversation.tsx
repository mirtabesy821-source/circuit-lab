import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '../../components/base/Button.js'
import { IconCloseOutline16, IconMicOutline16 } from '../../components/base/icons.js'
import { openSettings, useSettingsDialog } from '../../components/settings/settingsDialogState.js'
import { translate, useTranslate } from '../../i18n/index.js'
import { usesHostedTrial } from '../../services/api/hostedTrial.js'
import { transcribe } from '../../services/api/speech.js'
import { sendConversationTurn, useChatStore } from '../../services/chat/store.js'
import { isProviderReady, useSettings } from '../../services/settings.js'
import { openConversationMic } from '../../services/speech/conversationMic.js'
import { MicrophoneBusyError } from '../../services/speech/microphone.js'
import { readReply } from '../../services/speech/readReply.js'
import type { Workspace } from '../experiment/editorGraph.js'
import type { VoiceCanvasAction } from '../experiment/voiceCanvasAction.js'
import { XiaoluCompanion } from '../xiaolu/XiaoluCompanion.js'
import type { XiaoluPose } from '../xiaolu/XiaoluActor.js'
import styles from './VoiceConversation.module.css'

type Status =
  | 'callOpening'
  | 'callListening'
  | 'callHearing'
  | 'callRecognizing'
  | 'callThinking'
  | 'callSpeaking'
  | 'callEmpty'
type Call = {
  lifetime: AbortController
  turn?: AbortController
  sessionId: string | null
  creatingSession: boolean
}

const poses: Record<Status, XiaoluPose> = {
  callOpening: 'listening',
  callListening: 'listening',
  callHearing: 'listening',
  callRecognizing: 'thinking',
  callThinking: 'thinking',
  callSpeaking: 'speaking',
  callEmpty: 'listening',
}

function describeError(error: unknown) {
  if (error instanceof MicrophoneBusyError) {
    return translate('voiceMicBusy')
  }
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return translate('voiceInputPermissionDenied')
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return translate('voiceInputNoDevice')
  }
  return error instanceof Error ? error.message : String(error)
}

export function VoiceConversation({
  disabled,
  host,
  companionHost,
  workspace,
}: {
  disabled: boolean
  host: HTMLElement | null
  companionHost: HTMLElement | null
  workspace?: Workspace
}) {
  const t = useTranslate()
  const panelId = useId()
  const panel = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const [opened, setOpened] = useState(false)
  const [status, setStatus] = useState<Status | null>(null)
  const [error, setError] = useState('')
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [action, setAction] = useState<VoiceCanvasAction>()
  const callRef = useRef<Call | null>(null)
  const settled = useRef<Promise<unknown>>(Promise.resolve())
  const keyReady = useSettings(
    (s) => isProviderReady(s) && Boolean(s.apiKey || usesHostedTrial(s.apiKey))
  )

  const stop = useCallback(() => {
    const call = callRef.current
    callRef.current = null
    call?.turn?.abort()
    call?.lifetime.abort()
    setAction(undefined)
    setStatus(null)
  }, [])

  useEffect(() => {
    const unsubscribe = useChatStore.subscribe((state, previous) => {
      const call = callRef.current
      if (
        state.importingHistory ||
        (state.activeId !== previous.activeId && !call?.creatingSession)
      ) {
        stop()
        setOpened(false)
        setQuestion('')
        setAnswer('')
        setError('')
      }
    })
    const dialog = useSettingsDialog.subscribe((state, previous) => {
      if (state.open && !previous.open) {
        stop()
        setOpened(false)
      }
    })
    const settings = useSettings.subscribe((now, prev) => {
      if (
        now.provider !== prev.provider ||
        now.apiKey !== prev.apiKey ||
        now.customProvider !== prev.customProvider ||
        now.locale !== prev.locale
      ) {
        stop()
      }
    })
    window.addEventListener('pagehide', stop)
    return () => {
      unsubscribe()
      settings()
      dialog()
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [stop])

  useEffect(() => {
    if (!action) {
      return
    }
    const timer = window.setTimeout(() => setAction(undefined), 1800)
    return () => window.clearTimeout(timer)
  }, [action])

  useEffect(() => {
    if (opened) {
      panel.current?.focus({ preventScroll: true })
    }
  }, [opened])

  function fail(call: Call, reason: unknown) {
    if (callRef.current !== call) {
      return
    }
    stop()
    setError(describeError(reason))
  }

  async function respond(call: Call, wav: Blob) {
    call.turn?.abort()
    const turn = new AbortController()
    call.turn = turn
    const { signal } = turn
    try {
      setStatus('callRecognizing')
      const settings = useSettings.getState()
      const transcript = (await transcribe(settings.apiKey ?? '', wav, signal)).trim()
      signal.throwIfAborted()
      if (!transcript) {
        setStatus('callEmpty')
        return
      }
      setQuestion(transcript)
      setAnswer('')
      setStatus('callThinking')
      await settled.current
      signal.throwIfAborted()
      // The first turn synchronously creates and selects the session containing the draft.
      call.creatingSession = call.sessionId === null
      let reply
      try {
        reply = sendConversationTurn(call.sessionId, transcript, signal)
        call.sessionId = useChatStore.getState().activeId
      } finally {
        call.creatingSession = false
      }
      // A new turn must wait until the interrupted chat stream releases the session.
      settled.current = Promise.allSettled([reply])
      const result = await reply
      signal.throwIfAborted()
      setAnswer(result.text)
      setAction(result.action)
      setStatus('callSpeaking')
      await readReply(result.text, signal)
      signal.throwIfAborted()
      setStatus('callListening')
    } catch (reason) {
      if (!signal.aborted) {
        fail(call, reason)
      }
    } finally {
      if (call.turn === turn) {
        call.turn = undefined
      }
    }
  }

  async function start() {
    if (callRef.current) {
      return
    }
    setError('')
    const { activeId, streaming } = useChatStore.getState()
    if (activeId && streaming[activeId]) {
      setError(t('callBusy'))
      return
    }
    if (!window.xiaoluVoice.supported) {
      setError(t('callUnsupported'))
      return
    }
    const call: Call = {
      sessionId: activeId,
      creatingSession: false,
      lifetime: new AbortController(),
    }
    callRef.current = call
    setQuestion('')
    setAnswer('')
    setStatus('callOpening')
    try {
      await window.xiaoluVoice.unlock()
      call.lifetime.signal.throwIfAborted()
      await openConversationMic(
        {
          onSpeechStart() {
            if (callRef.current !== call) {
              return
            }
            call.turn?.abort()
            setAction(undefined)
            setStatus('callHearing')
          },
          onUtterance(wav) {
            if (callRef.current === call) {
              void respond(call, wav)
            }
          },
          onError: (reason) => fail(call, reason),
        },
        call.lifetime.signal
      )
      if (callRef.current === call) {
        setStatus('callListening')
      }
    } catch (reason) {
      fail(call, reason)
    }
  }

  function close() {
    stop()
    setOpened(false)
    trigger.current?.focus({ preventScroll: true })
  }

  const visibleAction =
    action && workspace?.active === action.graphIndex && workspace.version === action.version
      ? action
      : undefined

  return (
    <>
      <button
        type="button"
        className={styles.entry}
        disabled={disabled}
        aria-expanded={opened}
        aria-controls={panelId}
        onClick={(event) => {
          trigger.current = event.currentTarget
          setError('')
          setOpened(true)
          panel.current?.focus({ preventScroll: true })
        }}
      >
        <IconMicOutline16 />
        <span>{t('voiceConversation')}</span>
      </button>
      {host &&
        createPortal(
            <XiaoluCompanion
              host={host}
              action={visibleAction}
              pose={status ? poses[status] : 'idle'}
              expanded={opened}
              panelId={panelId}
              disabled={disabled}
              onClick={() => {
                const active = document.activeElement
                if (active instanceof HTMLButtonElement) {
                  trigger.current = active
                }
                setOpened(true)
                if (keyReady && !callRef.current) {
                  void start()
                } else {
                  panel.current?.focus({ preventScroll: true })
                }
              }}
            />,
            companionHost ?? host
        )}
      {host && opened &&
        createPortal(
              <section
                className={styles.panel}
                ref={panel}
                role="dialog"
                id={panelId}
                aria-label={t('voiceConversation')}
                tabIndex={-1}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.stopPropagation()
                    close()
                  }
                }}
              >
                <header className={styles.header}>
                  <strong>{t('xiaoluTalk')}</strong>
                  <button type="button" aria-label={t('close')} title={t('close')} onClick={close}>
                    <IconCloseOutline16 />
                  </button>
                </header>
                {status ? (
                  <p role="status" className={styles.status}>
                    {t(status)}
                  </p>
                ) : (
                  <p>{t('callIntro')}</p>
                )}
                {(question || answer) && (
                  <div className={styles.transcript}>
                    {question && (
                      <p className={styles.caption}>
                        <strong>{t('callYou')}</strong>
                        {question}
                      </p>
                    )}
                    {answer && (
                      <p className={styles.caption}>
                        <strong>{t('xiaoluName')}</strong>
                        {answer}
                      </p>
                    )}
                  </div>
                )}
                {error && <p role="alert">{error}</p>}
                {!keyReady && <p>{t('callNeedsKey')}</p>}
                <div className={styles.actions}>
                  {status ? (
                    <>
                      <Button size="s" variant="outlined" onClick={close}>
                        {t('callEnd')}
                      </Button>
                      {(status === 'callRecognizing' ||
                        status === 'callThinking' ||
                        status === 'callSpeaking') && (
                        <Button
                          size="s"
                          onClick={() => {
                            callRef.current?.turn?.abort()
                            setAction(undefined)
                            setStatus('callListening')
                          }}
                        >
                          {t('callInterrupt')}
                        </Button>
                      )}
                    </>
                  ) : keyReady ? (
                    <Button onClick={() => void start()}>{t('callStart')}</Button>
                  ) : (
                    <Button
                      onClick={() => {
                        close()
                        openSettings('data')
                      }}
                    >
                      {t('settings')}
                    </Button>
                  )}
                </div>
              </section>,
          host
        )}
    </>
  )
}
