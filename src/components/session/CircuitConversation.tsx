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
const seconds = (ms?: number) => ms === undefined ? '—' : (ms / 1000).toFixed(1)
const roundLabels = { read: 'photoReadRound', draw: 'photoDrawRound', correct: 'photoCorrectRound', answer: 'photoAnswerRound' } as const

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
  const timings = message.photoTiming
  const requestTimes = timings && t('photoRequestTimes', {
    start: seconds(timings.firstRequestMs), response: seconds(timings.firstResponseMs), rounds: timings.requestsToDrawing ?? '—',
  })
  return (
    <article
      className={styles.turn}
      data-student="false"
      data-latest-reply={latestReplyText !== undefined || undefined}
      aria-label="AI 助教"
    >
      <div className={styles.aiHeader} style={{ alignItems: 'baseline' }}>
        <span className={styles.aiBadge}>{message.workspace ? 'AI 助教 · 按答复时的接线分析' : 'AI 助教'}</span>
        {timings && (
          <details style={{ fontSize: 12, minWidth: 0 }}>
            <summary style={{ cursor: 'pointer' }} title={requestTimes}>
              {timings.requestsToDrawing === 0 && message.stopReason !== 'refusal' && t('photoLocalWiring') + ' · '}
              {timings.drawingMs !== undefined
                ? t('photoDrawingTime', { seconds: seconds(timings.drawingMs) }) : t('photoTimingDetails')}
              {timings.totalMs !== undefined && ' · ' + t('photoTotalTime', { seconds: seconds(timings.totalMs) })}
            </summary>
            <p>{requestTimes}</p>
            {!!timings.rounds?.length && <>
              <p>{t('photoRoundScope')}</p>
              <ol style={{ paddingInlineStart: '1.5em' }}>
                {timings.rounds.map((round, i) => <li key={i}>{t('photoRoundTimes', {
                  stage: t(roundLabels[round.stage]), output: seconds(round.firstOutputMs), content: seconds(round.firstContentMs),
                  remaining: seconds(round.durationMs !== undefined && round.firstOutputMs !== undefined
                    ? round.durationMs - round.firstOutputMs : undefined), total: seconds(round.durationMs),
                })}{round.validationIssue && <div>{t('photoValidationIssue', { reason: round.validationIssue })}</div>}</li>)}
              </ol>
            </>}
          </details>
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
