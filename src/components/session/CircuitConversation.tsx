import { memo, useId, useLayoutEffect, useRef, useState } from 'react'
import { conversationText } from '../../features/experiment/sessionCanvas.js'
import { useTranslate } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { describeReply } from '../../services/chat/describe.js'
import type { AssistantMessage, Message, Session } from '../../services/chat/types.js'
import { IconChevronDownOutline14, IconChevronRightOutline14, IconThinkOutline16 } from '../base/icons.js'
import { MessageFile } from '../messages/MessageFile.js'
import { Markdown } from '../markdown/Markdown.js'
import styles from './CanvasWorkspace.module.css'

const assistantContent = (message: AssistantMessage, latest = false) => ({
  text: conversationText(message) || (latest && message.status === 'error' ? '' : describeReply(message)?.text) || '',
  thinking: message.stopReason === 'refusal' || message.thinking === false ? '' : message.blocks
    .filter(block => block.type === 'thinking')
    .map(block => block.thinking.trim())
    .filter(Boolean)
    .join('\n\n'),
})

function ThinkingDisclosure({ content, active, messageId }: { content: string; active: boolean; messageId: string }) {
  const t = useTranslate()
  const contentId = useId()
  const [userExpanded, setUserExpanded] = useState<boolean>()
  const expanded = userExpanded ?? active
  return (
    <div>
      <button
        type="button"
        className={styles.thinkingToggle}
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setUserExpanded(!expanded)}
      >
        <IconThinkOutline16 />
        {t(active ? 'messageThinking' : 'thinkingSwitch')}
        {expanded ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
      </button>
      <div id={contentId} hidden={!expanded} className={styles.thinkingContent} data-active={active || undefined}>
        {expanded && <Markdown content={content} loading={active} cacheKey={messageId + '-thinking'} disableLink />}
      </div>
    </div>
  )
}

const Turn = memo(function Turn({
  message,
  latestReply,
}: {
  message: Message
  latestReply?: ReturnType<typeof assistantContent>
}) {
  const t = useTranslate()
  const student = message.role === 'user'
  const reply = student ? undefined : latestReply ?? assistantContent(message)
  const text = student ? message.content : reply?.text
  const showLocalWiring = !student && message.photoTiming?.requestsToDrawing === 0 && message.stopReason !== 'refusal'
  if (!text && (student ? message.files.length === 0 : !showLocalWiring && !reply?.thinking)) {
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
      data-latest-reply={latestReply !== undefined || undefined}
      aria-label="AI 助教"
    >
      <div className={styles.aiHeader}>
        <span className={styles.aiBadge}>{message.workspace ? 'AI 助教 · 按答复时的接线分析' : 'AI 助教'}</span>
        {showLocalWiring && <small>{t('photoLocalWiring')}</small>}
      </div>
      <div className={styles.aiBody}>
        {reply?.thinking && (
          <ThinkingDisclosure
            content={reply.thinking}
            active={message.status === 'streaming' && (!text || message.blocks.at(-1)?.type === 'thinking')}
            messageId={message.id}
          />
        )}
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
  const latestReply = latest?.role === 'assistant' ? assistantContent(latest, true) : undefined
  const replyId = latestReply?.text || latestReply?.thinking ? latest?.id : undefined
  const anchorId = replyId ?? messages.findLast((message) => message.role === 'user')?.id

  useLayoutEffect(() => {
    const viewport = log.current
    if (!open || !viewport || !anchorId || anchorId === positionedId.current) {
      return
    }
    const reply = replyId && viewport.lastElementChild
    if (reply) {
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
              latestReply={message === latest ? latestReply : undefined}
            />
          ))
        ) : (
          <p className={styles.prompt}>{t('emptyConversation')}</p>
        )}
      </div>
    </section>
  )
}
