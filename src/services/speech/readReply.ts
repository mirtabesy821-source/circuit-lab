import { translate } from '../../i18n/index.js'

const MAX_PHRASE_LENGTH = 160

type LocalUtterance = {
  text: string
  onend: (() => void) | null
  onerror: ((event: { error: string }) => void) | null
}

declare global {
  interface Window {
    xiaoluVoice: {
      supported: boolean
      unlock(): Promise<void>
      speak(utterance: LocalUtterance): void
      cancel(): void
    }
  }
}

function speechPhrases(text: string) {
  const phrases: string[] = []
  let phrase = ''
  const flush = () => {
    const trimmed = phrase.trim()
    if (trimmed) {
      phrases.push(trimmed)
    }
    phrase = ''
  }
  // Read 0.25 and JvoltReturn.a as single tokens before interpreting any full stop.
  const tokens = /[\w-]+(?:\.[\w-]+)*|\.\d+|([。！？.!?]+)|(\r\n?|\n)|./gu
  for (const [token, punctuation, newline] of text.matchAll(tokens)) {
    if (newline || phrase.length + token.length > MAX_PHRASE_LENGTH) {
      flush()
    }
    if (newline) {
      continue
    }
    let offset = 0
    while (token.length - offset > MAX_PHRASE_LENGTH) {
      phrases.push(token.slice(offset, offset + MAX_PHRASE_LENGTH))
      offset += MAX_PHRASE_LENGTH
    }
    phrase += token.slice(offset)
    if (punctuation) {
      flush()
    }
  }
  flush()
  return phrases
}

/** Queue one short utterance at a time so an interruption also discards the unread text. */
export async function readReply(text: string, signal: AbortSignal) {
  const synthesis = window.xiaoluVoice
  for (const phrase of speechPhrases(text)) {
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const utterance: LocalUtterance = { text: phrase, onend: null, onerror: null }
      function cleanup() {
        signal.removeEventListener('abort', interrupt)
        utterance.onend = null
        utterance.onerror = null
      }
      function interrupt() {
        cleanup()
        synthesis.cancel()
        reject(signal.reason)
      }
      utterance.onend = () => {
        cleanup()
        resolve()
      }
      utterance.onerror = (event) => {
        cleanup()
        reject(new Error(translate('callSpeechError', { reason: event.error })))
      }
      signal.addEventListener('abort', interrupt, { once: true })
      try {
        synthesis.speak(utterance)
      } catch (error) {
        cleanup()
        reject(error)
      }
    })
  }
}
