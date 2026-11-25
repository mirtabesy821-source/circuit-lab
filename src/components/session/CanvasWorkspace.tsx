import type { ReactNode } from 'react'
import { addToCanvas, paletteType, readDropped } from '../../features/experiment/PartPalette.js'
import { showToast } from '../base/toastState.js'
import { useIsMobile } from '../../app/viewport.js'
import { CircuitCanvas } from '../../features/experiment/CircuitCanvas.js'
import { VIEW_WIDTH } from '../../features/experiment/board.js'
import type { getSessionCanvas } from '../../features/experiment/sessionCanvas.js'
import { regenerateReply } from '../../services/chat/store.js'
import type { Session } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { useTranslate } from '../../i18n/index.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MobileHeader } from './MobileHeader.js'
import { CircuitConversation } from './CircuitConversation.js'
import styles from './CanvasWorkspace.module.css'

export const CanvasWorkspace = ({
  session,
  canvas,
  streaming,
  building,
  siderCollapsed,
  tools,
}: {
  session?: Session
  canvas?: ReturnType<typeof getSessionCanvas>
  streaming: boolean
  building: boolean
  siderCollapsed: boolean
  tools: ReactNode
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const title = session?.title || t('untitledCanvas')
  const retryId = canvas?.retryId
  return (
    <div className={styles.container}>
      <header className={styles.canvasBar} data-collapsed={siderCollapsed} data-mobile={isMobile}>
        {isMobile ? (
          <MobileHeader title={title} showNewChat={Boolean(session)} />
        ) : (
          <span>{title}</span>
        )}
        {tools}
      </header>
      <section
        className={styles.sheet}
        aria-label={t('canvasName')}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(paletteType)) {
            e.preventDefault()
          }
        }}
        onDrop={(e) => {
          const kind = readDropped(e.dataTransfer)
          if (!kind) {
            return
          }
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          const x = ((e.clientX - r.left) / r.width) * VIEW_WIDTH,
            y = ((e.clientY - r.top) / r.height) * 340
          try {
            addToCanvas(session?.id ?? null, canvas?.drawing?.workspace, kind, { x, y })
          } catch (error) {
            showToast(String(error))
          }
        }}
      >
        {canvas?.drawing && session ? (
          <div className={styles.board}>
            <CircuitCanvas
              key={session.id + '/' + (canvas.drawing.uploadId ?? '')}
              schematic={Boolean(canvas.drawing.uploadId)}
              replyId={canvas.drawing.replyId}
              sessionId={session.id}
              workspace={canvas.drawing.workspace}
            />
          </div>
        ) : (
          <div className={styles.empty}>
            <div className={styles.drawing} aria-hidden="true">
              <div className={styles.blueprint}>
                <span className={styles.loop}>
                  <i />
                </span>
              </div>
            </div>
            <h1>{t('canvasName')}</h1>
            <p>{t(building ? 'buildModeHint' : 'emptyCanvasHint')}</p>
          </div>
        )}
      </section>
      <CircuitConversation key={session?.id ?? 'new'} session={session} />
      <div className={styles.composer}>
        <div role="status" className={styles.status}>
          {streaming
            ? t('drawingInProgress')
            : canvas?.notice &&
              canvas.notice.presentation !== 'response' && (
                <>
                  <span>{canvas.notice.text}</span>
                  {canvas.notice.action === 'apiKey' && (
                    <button type="button" onClick={() => openSettings('data')}>
                      {t('changeApiKey')}
                    </button>
                  )}
                  {canvas.notice.action === 'topUp' && (
                    <a href="https://platform.deepseek.com/top_up" target="_blank" rel="noreferrer">
                      {t('topUp')}
                    </a>
                  )}
                  {session && retryId && (
                    <button type="button" onClick={() => regenerateReply(session.id, retryId)}>
                      {t('retry')}
                    </button>
                  )}
                </>
              )}
        </div>
        <ChatInput sessionId={session?.id ?? null} />
      </div>
    </div>
  )
}
