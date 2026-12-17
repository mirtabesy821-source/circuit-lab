import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { CircuitCanvas } from '../../features/experiment/CircuitCanvas.js'
import { VoiceConversation } from '../../features/voiceConversation/VoiceConversation.js'
import type { getSessionCanvas } from '../../features/experiment/sessionCanvas.js'
import { newChat, regenerateReply, saveCanvasEdit } from '../../services/chat/store.js'
import { quickExperiment, type QuickExperimentKind } from '../../features/experiment/quickExperiment.js'
import { inspectCircuit } from '../../features/experiment/inspectCircuit.js'
import { ExperimentGuide, QuickStart } from './QuickStart.js'
import './quickStart.css'
import { useSettings } from '../../services/settings.js'
import type { Session } from '../../services/chat/types.js'
import { ensureApiKey, openSettings } from '../settings/settingsDialogState.js'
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
  modes,
  tools,
  voiceDisabled,
  onOpenRealLab,
  chatOpenSignal,
}: {
  session?: Session
  canvas?: ReturnType<typeof getSessionCanvas>
  streaming: boolean
  building: boolean
  siderCollapsed: boolean
  modes: ReactNode
  tools: ReactNode
  voiceDisabled: boolean
  onOpenRealLab?: () => void
  chatOpenSignal?: number
}) => {
  const t = useTranslate()
  const inquiry = useSettings(state => state.inquiryMode)
  const isMobile = useIsMobile()
  const frame = useRef<HTMLDivElement>(null)
  const [voiceHost, setVoiceHost] = useState<HTMLDivElement | null>(null)
  const [companionHost, setCompanionHost] = useState<HTMLSpanElement | null>(null)
  const [annotationFooter, setAnnotationFooter] = useState<HTMLElement | null>(null)
  const [compact, setCompact] = useState(isMobile)
  useLayoutEffect(() => {
    const el = frame.current
    if (!el) {
      return
    }
    const measure = () => setCompact(el.clientWidth < 760)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const [showChat, setShowChat] = useState<boolean>()
  const [toolsExpanded, setToolsExpanded] = useState(false)
  const toolsCollapsed = isMobile && !toolsExpanded
  const toolsId = useId()
  const toolsToggleRef = useRef<HTMLButtonElement>(null)
  const [experiment, setExperiment] = useState<{ id: string; kind: QuickExperimentKind }>()
  const welcome = !session && !building && !inquiry && !streaming
  const guide = experiment && session?.id === experiment.id && !building && !inquiry && !streaming
    && canvas?.drawing?.replyId === 'manual' ? experiment.kind : undefined
  const chatOpen = showChat ?? (isMobile ? !building && !inquiry && !welcome && !guide : !compact)
  const startExperiment = (kind: QuickExperimentKind) => {
    const workspace = quickExperiment(kind)
    const id = saveCanvasEdit(null, workspace, undefined, workspace.graphs[0].title)
    setExperiment({ id, kind })
    if (compact) {
      setShowChat(false)
    }
    setToolsExpanded(false)
  }
  const chatId = useId()
  const chatRef = useRef<HTMLElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const openChat = () => {
    setShowChat(true)
    requestAnimationFrame(() => chatRef.current?.querySelector('textarea')?.focus())
  }
  useEffect(() => {
    if (chatOpenSignal) {
      setShowChat(true)
    }
  }, [chatOpenSignal])
  const singleGraph =
    canvas?.drawing?.workspace.graphs.length === 1 ? canvas.drawing.workspace.graphs[0] : undefined
  const title =
    (singleGraph?.title && singleGraph.title !== '自建电路'
      ? singleGraph.title
      : session?.title || singleGraph?.title) || (welcome ? '电路实验室' : t('untitledCanvas'))
  const retryId = canvas?.retryId
  return (
    <div
      ref={frame}
      className={styles.container}
      data-chat={chatOpen}
      data-compact={compact}
      data-mobile={isMobile}
      data-tools-collapsed={toolsCollapsed}
    >
      <header className={styles.canvasBar} data-collapsed={siderCollapsed}>
        {isMobile ? (
          <MobileHeader title={title} showNewChat={false} />
        ) : (
          <span>{title}</span>
        )}
        {isMobile && (
          <button
            type="button"
            className={styles.chatToggle}
            ref={toolsToggleRef}
            aria-expanded={toolsExpanded}
            aria-controls={toolsId}
            onClick={() => setToolsExpanded((open) => !open)}
          >
            {t('canvasTools')}
            <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d={toolsExpanded ? 'm2 8 4-4 4 4' : 'm2 4 4 4 4-4'} stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>
        )}
        <div id={toolsId} data-canvas-tools="">
          {modes}
          {tools}
          <VoiceConversation disabled={voiceDisabled} host={voiceHost} companionHost={companionHost} workspace={canvas?.drawing?.workspace} />
          <button
            type="button"
            className={styles.chatToggle}
            ref={toggleRef}
            aria-expanded={chatOpen}
            aria-controls={chatId}
            onClick={() => (chatOpen ? setShowChat(false) : openChat())}
          >
            <svg width={14} height={14} viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M3 3.5h10a1.5 1.5 0 0 1 1.5 1.5v5.8a1.5 1.5 0 0 1-1.5 1.5H7.2L4.2 14.4v-2.1H3A1.5 1.5 0 0 1 1.5 10.8V5A1.5 1.5 0 0 1 3 3.5Z"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            </svg>
            <span>{t('circuitConversation')}</span>
          </button>
        </div>
      </header>
      <section className={styles.sheet} data-canvas-sheet="" data-photo-reading={Boolean(!building && canvas?.drawing?.uploadId)} aria-label={t('canvasName')}>
        <div className={styles.board}>
          {guide && singleGraph && (
            <ExperimentGuide kind={guide} graph={singleGraph} inspect={inspectCircuit} companionRef={setCompanionHost}
              back={newChat} dismiss={() => setExperiment(undefined)} />
          )}
          <CircuitCanvas
            key={(session?.id ?? 'new') + '/' + (canvas?.drawing?.uploadId ?? '')}
            centerDrawing={Boolean(guide) || (!building && Boolean(canvas?.drawing && canvas.drawing.replyId !== 'manual'))}
            schematic={Boolean(canvas?.drawing?.uploadId)}
            replyId={canvas?.drawing?.replyId ?? 'empty'}
            sessionId={session?.id ?? null}
            workspace={canvas?.drawing?.workspace}
            annotationFooter={annotationFooter}
            onAsk={openChat}
            onOpenRealLab={onOpenRealLab}
          />
        </div>
        {welcome ? <QuickStart start={startExperiment} companionRef={setCompanionHost} /> : !canvas?.drawing && (
          <div className={styles.empty}>
            <div className={styles.drawing} aria-hidden="true">
              <div className={styles.blueprint}>
                <span className={styles.loop}>
                  <i />
                </span>
              </div>
            </div>
            <h1>{t('canvasName')}</h1>
            <p>{t(inquiry ? 'inquiryStartHint' : building ? 'buildModeHint' : 'emptyCanvasHint')}</p>
          </div>
        )}
      </section>
      <div className={styles.voiceLayer} ref={setVoiceHost} />
      <aside
        id={chatId}
        ref={chatRef}
        className={styles.chatPanel}
        hidden={!chatOpen}
        aria-label={t('circuitConversation')}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.defaultPrevented) {
            setShowChat(false)
            const trigger = toolsCollapsed ? toolsToggleRef : toggleRef
            trigger.current?.focus()
          }
        }}
      >
        <CircuitConversation key={session?.id ?? 'new'} session={session} open={chatOpen} />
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
                      <a
                        href="https://platform.deepseek.com/top_up"
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t('topUp')}
                      </a>
                    )}
                    {session && retryId && (
                      <button type="button" onClick={() => ensureApiKey() && regenerateReply(session.id, retryId)}>
                        {t('retry')}
                      </button>
                    )}
                  </>
                )}
          </div>
          <ChatInput sessionId={session?.id ?? null} />
        </div>
      </aside>
      <footer className={styles.annotationFooter} ref={setAnnotationFooter} aria-label="画布标注" />
    </div>
  )
}
