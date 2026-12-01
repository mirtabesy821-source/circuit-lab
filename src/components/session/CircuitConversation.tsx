import { memo, useLayoutEffect, useRef } from 'react'
import { conversationText } from '../../features/experiment/sessionCanvas.js'
import { useTranslate } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { describeReply } from '../../services/chat/describe.js'
import type { Message, Session } from '../../services/chat/types.js'
import { MessageFile } from '../messages/MessageFile.js'
import { Markdown } from '../markdown/Markdown.js'
import styles from './CanvasWorkspace.module.css'

const Turn = memo(function Turn({ message }: { message: Message }) {
  const t = useTranslate()
  const student = message.role === 'user'
  const text = student ? message.content : conversationText(message) || describeReply(message)?.text
  if (!text && (!student || message.files.length === 0)) {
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
    <article className={styles.turn} data-student="false" aria-label="AI 助教">
      <div className={styles.aiHeader}>
        <span className={styles.aiBadge}>{message.workspace ? 'AI 助教 · 按答复时的接线分析' : 'AI 助教'}</span>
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

export function CircuitConversation({ session }: { session?: Session }) {
  const t = useTranslate()
  const messages = session ? getVisibleMessages(session) : []
  const log = useRef<HTMLDivElement>(null),
    content = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const previousTop = useRef(0)
  const questionId = messages.findLast((message) => message.role === 'user')?.id
  useLayoutEffect(() => {
    following.current = true
    const viewport = log.current
    if (viewport) {
      viewport.scrollTop = viewport.scrollHeight
      previousTop.current = viewport.scrollTop
    }
  }, [questionId])
  useLayoutEffect(() => {
    const viewport = log.current,
      body = content.current
    if (!viewport || !body) {
      return
    }
    const follow = () => {
      if (following.current) {
        viewport.scrollTop = viewport.scrollHeight
        previousTop.current = viewport.scrollTop
      }
    }
    const observer = new ResizeObserver(follow)
    observer.observe(body)
    observer.observe(viewport)
    follow()
    return () => observer.disconnect()
  }, [])
  return (
    <section className={styles.discussion} aria-label={t('circuitConversation')}>
      <h2>{t('circuitConversation')}</h2>
      <div
        ref={log}
        className={styles.log}
        role="log"
        aria-label={t('circuitConversation')}
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 20) {
            following.current = true
          } else if (el.scrollTop < previousTop.current) {
            following.current = false
          }
          previousTop.current = el.scrollTop
        }}
      >
        <div ref={content}>
          {messages.length ? (
            messages.map((message) => <Turn key={message.id} message={message} />)
          ) : (
            <p className={styles.prompt}>{t('emptyConversation')}</p>
          )}
        </div>
      </div>
    </section>
  )
}
