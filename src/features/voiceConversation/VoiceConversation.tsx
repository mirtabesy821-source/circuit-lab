import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '../../components/base/Button.js'
import { IconMicOutline16 } from '../../components/base/icons.js'
import { Modal } from '../../components/base/Modal.js'
import { openSettings } from '../../components/settings/settingsDialogState.js'
import { translate, useTranslate } from '../../i18n/index.js'
import { usesHostedTrial } from '../../services/api/hostedTrial.js'
import { transcribe } from '../../services/api/speech.js'
import { sendConversationTurn, useChatStore } from '../../services/chat/store.js'
import { isProviderReady, useSettings } from '../../services/settings.js'
import { openConversationMic } from '../../services/speech/conversationMic.js'
import { readReply } from '../../services/speech/readReply.js'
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

function describeError(error: unknown) {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return translate('voiceInputPermissionDenied')
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return translate('voiceInputNoDevice')
  }
  return error instanceof Error ? error.message : String(error)
}

export function VoiceConversation({ disabled }: { disabled: boolean }) {
  const t = useTranslate()
  const [opened, setOpened] = useState(false)
  const [status, setStatus] = useState<Status | null>(null)
  const [error, setError] = useState('')
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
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
    setStatus(null)
  }, [])

  useEffect(() => {
    const unsubscribe = useChatStore.subscribe((state) => {
      const call = callRef.current
      if (
        call &&
        (state.importingHistory || (!call.creatingSession && state.activeId !== call.sessionId))
      ) {
        stop()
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
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [stop])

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
      setStatus('callSpeaking')
      await readReply(result.text, settings.locale, signal)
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
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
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
      window.speechSynthesis.getVoices()
      window.speechSynthesis.resume()
      await openConversationMic(
        {
          onSpeechStart() {
            if (callRef.current !== call) {
              return
            }
            call.turn?.abort()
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
  }

  return (
    <>
      <button
        type="button"
        className={styles.entry}
        disabled={disabled}
        onClick={() => {
          setError('')
          setOpened(true)
        }}
      >
        <IconMicOutline16 />
        <span>{t('voiceConversation')}</span>
      </button>
      {opened && (
        <Modal
          title={t('voiceConversation')}
          closable
          onClose={close}
          className={styles.panel}
          mainClassName={styles.body}
        >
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
                  <strong>{t('callAnswer')}</strong>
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
                <Button variant="outlined" onClick={stop}>
                  {t('callEnd')}
                </Button>
                {(status === 'callRecognizing' ||
                  status === 'callThinking' ||
                  status === 'callSpeaking') && (
                  <Button
                    onClick={() => {
                      callRef.current?.turn?.abort()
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
        </Modal>
      )}
    </>
  )
}
