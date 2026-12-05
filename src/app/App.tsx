import { useEffect, useMemo, useState } from 'react'
import { PartPalette } from '../features/experiment/PartPalette.js'
import { VoiceBoard } from '../features/voiceBoard/VoiceBoard.js'
import { VoiceConversation } from '../features/voiceConversation/VoiceConversation.js'
import { RealLabModal } from '../features/experiment/RealLabModal.js'
import { getSessionCanvas } from '../features/experiment/sessionCanvas.js'
import { useTranslate } from '../i18n/index.js'
import { setInquiryMode, useSettings } from '../services/settings.js'
import { useAccount } from '../services/account.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { CanvasWorkspace } from '../components/session/CanvasWorkspace.js'
import { OperationGuide } from '../components/session/OperationGuide.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { AccountDialog } from '../components/settings/AccountDialog.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import styles from './App.module.css'

export const App = () => {
  const t = useTranslate()
  const [mode, setMode] = useState<'ai' | 'build'>('ai')
  const [realLabOpen, setRealLabOpen] = useState(false)
  const [chatOpenSignal, setChatOpenSignal] = useState(0)
  const isMobile = useIsMobile()
  const accountOpen = useAccount(state => state.open)
  const locale = useSettings((state) => state.locale)
  const inquiryMode = useSettings((state) => state.inquiryMode)
  // 移动端侧边栏以独立抽屉管理开合状态
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const canvas = useMemo(() => session && getSessionCanvas(session, t), [session, t])

  usePreventPageScroll(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initChat()
  }, [])

  const activeMode: 'build' | 'ai' | 'inquiry' = inquiryMode ? 'inquiry' : mode

  const workspaceModes = (
    <div className={styles.modeSwitch} role="group" aria-label={t('workspaceMode')}>
      <button
        type="button"
        className={styles.modeOption}
        aria-pressed={activeMode === 'build'}
        title={t('buildModeHint')}
        onClick={() => {
          setMode('build')
          if (inquiryMode) {
            setInquiryMode(false)
          }
        }}
      >
        {t('buildModeShort')}
      </button>
      <button
        type="button"
        className={styles.modeOption}
        aria-pressed={activeMode === 'ai'}
        title={t('aiModeHint')}
        onClick={() => {
          setMode('ai')
          if (inquiryMode) {
            setInquiryMode(false)
          }
        }}
      >
        {t('aiModeShort')}
      </button>
      <button
        type="button"
        className={styles.modeOption}
        data-tone="inquiry"
        aria-pressed={activeMode === 'inquiry'}
        title={t('inquiryModeHint')}
        onClick={() => {
          setMode('ai')
          setInquiryMode(true)
        }}
      >
        {t('inquiryModeShort')}
      </button>
    </div>
  )
  const workspaceTools = (
    <div className={styles.modeRail}>
      <PartPalette
        sessionId={activeId}
        workspace={canvas?.drawing?.workspace}
        disabled={!ready || importingHistory || (activeId !== null && !session)}
      />
      <button
        type="button"
        className={styles.realLabButton}
        aria-label={t('realLabCapture')}
        title={t('realLabCaptureHint')}
        disabled={!ready || importingHistory}
        onClick={() => setRealLabOpen(true)}
      >
        <svg
          className={styles.realLabIcon}
          width={14}
          height={14}
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2.2 5.2a1.4 1.4 0 0 1 1.4-1.4h1.5l.9-1.3h4l.9 1.3h1.5a1.4 1.4 0 0 1 1.4 1.4v6.6a1.4 1.4 0 0 1-1.4 1.4H3.6a1.4 1.4 0 0 1-1.4-1.4V5.2Z"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <circle cx="8" cy="8.6" r="2.3" stroke="currentColor" strokeWidth="1.4" />
        </svg>
        <span>{t('realLabCapture')}</span>
      </button>
      <VoiceConversation disabled={!ready || importingHistory || (activeId !== null && !session)} />
      <OperationGuide />
      <VoiceBoard onOpenChat={() => setChatOpenSignal(n => n + 1)} />
    </div>
  )

  return (
    <>
      <div
        ref={frameRef}
        className={styles.frame}
        data-mobile={isMobile}
        data-inquiry={inquiryMode || undefined}
        {...(accountOpen ? { inert: '' } : {})}
      >
        <AccountDialog />
        {isMobile ? <MobileSider /> : siderCollapsed ? null : <Sider />}
        <main className={styles.main}>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {siderCollapsed ? <CollapsedSider /> : null}
            {!ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                <div className={styles.loadingTools}>
                  {workspaceModes}
                  {workspaceTools}
                </div>
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <CanvasWorkspace
                session={session}
                canvas={canvas}
                building={mode === 'build'}
                streaming={streaming}
                siderCollapsed={siderCollapsed}
                modes={workspaceModes}
                tools={workspaceTools}
                onOpenRealLab={() => setRealLabOpen(true)}
                chatOpenSignal={chatOpenSignal}
              />
            )}
          </div>
        </main>
        <SearchPanel />
      </div>
      <RealLabModal
        open={realLabOpen}
        sessionId={activeId}
        onClose={() => setRealLabOpen(false)}
        onOpenChat={() => setChatOpenSignal((n) => n + 1)}
      />
      <SettingsDialog />
      <Toast />
    </>
  )
}
