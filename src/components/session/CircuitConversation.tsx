import { memo, useLayoutEffect, useRef } from 'react'
import { conversationText } from '../../features/experiment/sessionCanvas.js'
import { useTranslate } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { describeReply } from '../../services/chat/describe.js'
import type { AssistantMessage, Message, Session } from '../../services/chat/types.js'
import { MessageFile } from '../messages/MessageFile.js'
import { Markdown } from '../markdown/Markdown.js'
import styles from './CanvasWorkspace.module.css'

const assistantText = (message: AssistantMessage) =>
  conversationText(message) || describeReply(message)?.text || ''
const seconds = (ms: number) => (ms / 1000).toFixed(1)

const Turn = memo(function Turn({
  message,
  latestReplyText,
}: {
  message: Message
  latestReplyText?: string
}) {
  const t = useTranslate()
  const student = message.role === 'user'
  const text = student ? message.content : (latestReplyText ?? assistantText(message))
  if (!text && (student ? message.files.length === 0 : !message.photoTiming)) {
    return null
  }
  if (student) {
    return (
      <article className={styles.turn} data-student="true" aria-label={t('studentRole')}>
        {message.files.length > 0 && (
          <div className={styles.attachments}>
            {message.files.map((file) => (
              <MessageFile key={file.id} file={file} onRetry={null} />
            ))}
          </div>
        )}
        {text && <div className={styles.studentBubble}>{text}</div>}
      </article>
    )
  }
  return (
    <article
      className={styles.turn}
      data-student="false"
      data-latest-reply={latestReplyText !== undefined || undefined}
      aria-label="AI 助教"
    >
      <div className={styles.aiHeader}>
        <span className={styles.aiBadge}>{message.workspace ? 'AI 助教 · 按答复时的接线分析' : 'AI 助教'}</span>
        {message.photoTiming && (
          <small title={t('photoRequestTimes', {
            start: message.photoTiming.firstRequestMs === undefined ? '—' : seconds(message.photoTiming.firstRequestMs),
            response: message.photoTiming.firstResponseMs === undefined ? '—' : seconds(message.photoTiming.firstResponseMs),
            rounds: message.photoTiming.requestsToDrawing,
          })}>
            {message.photoTiming.requestsToDrawing === 0 && message.stopReason !== 'refusal' && t('photoLocalWiring') + ' · '}
            {t('photoDrawingTime', { seconds: seconds(message.photoTiming.drawingMs) })}
            {message.photoTiming.totalMs !== undefined && ' · ' + t('photoTotalTime', { seconds: seconds(message.photoTiming.totalMs) })}
          </small>
        )}
      </div>
      <div className={styles.aiBody}>
        {text && (
          <Markdown
            className={styles.aiMarkdown}
            content={text}
            cacheKey={message.id}
            loading={message.status === 'streaming'}
            disableLink={false}
          />
        )}
      </div>
    </article>
  )
})

export function CircuitConversation({ session, open }: { session?: Session; open: boolean }) {
  const t = useTranslate()
  const messages = session ? getVisibleMessages(session) : []
  const log = useRef<HTMLDivElement>(null)
  const positionedId = useRef<string>()
  const latest = messages.at(-1)
  const latestReplyText = latest?.role === 'assistant' ? assistantText(latest) : undefined
  const replyId = latestReplyText ? latest?.id : undefined
  const anchorId = replyId ?? messages.findLast((message) => message.role === 'user')?.id

  useLayoutEffect(() => {
    const viewport = log.current
    if (!open || !viewport || !anchorId || anchorId === positionedId.current) {
      return
    }
    if (replyId) {
      const reply = viewport.lastElementChild!
      viewport.scrollTop +=
        reply.getBoundingClientRect().top - viewport.getBoundingClientRect().top - viewport.clientTop
    } else {
      viewport.scrollTop = viewport.scrollHeight
    }
    positionedId.current = anchorId
  }, [anchorId, replyId, open])

  return (
    <section className={styles.discussion} aria-label={t('circuitConversation')}>
      <h2>{t('circuitConversation')}</h2>
      <div ref={log} className={styles.log} role="log" aria-label={t('circuitConversation')} tabIndex={0}>
        {messages.length ? (
          messages.map((message) => (
            <Turn
              key={message.id}
              message={message}
              latestReplyText={message === latest ? latestReplyText : undefined}
            />
          ))
        ) : (
          <p className={styles.prompt}>{t('emptyConversation')}</p>
        )}
      </div>
    </section>
  )
}
