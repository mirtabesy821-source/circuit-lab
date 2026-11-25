import { useEffect, useMemo, useState } from 'react'
import { PartPalette } from '../features/experiment/PartPalette.js'
import { getSessionCanvas } from '../features/experiment/sessionCanvas.js'
import { useTranslate } from '../i18n/index.js'
import { useSettings } from '../services/settings.js'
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
import { stopReadAloud } from '../services/speech/readAloud.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import styles from './App.module.css'

export const App = () => {
  const t = useTranslate()
  const [mode, setMode] = useState<'ai' | 'build'>('ai')
  const isMobile = useIsMobile()
  const accountOpen = useAccount(state => state.open)
  const locale = useSettings((state) => state.locale)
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
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initChat()
  }, [])

  const workspaceTools = (
    <aside className={styles.modeRail} aria-label={t('workspaceMode')}>
      <div className={styles.modePicker}>
        <span className={styles.modeGlyph} aria-hidden="true">
          {mode === 'ai' ? '✦' : '⊞'}
        </span>
        <select
          id="workspace-mode"
          aria-label={t('workspaceMode')}
          title={t(mode === 'ai' ? 'aiModeHint' : 'buildModeHint')}
          value={mode}
          onChange={(event) => setMode(event.target.value === 'build' ? 'build' : 'ai')}
        >
          <option value="build">{t('buildMode')}</option>
          <option value="ai">{t('aiMode')}</option>
        </select>
      </div>
      <PartPalette
        sessionId={activeId}
        workspace={canvas?.drawing?.workspace}
        disabled={!ready || importingHistory || (activeId !== null && !session)}
      />
      <OperationGuide />
    </aside>
  )

  return (
    <>
      <div ref={frameRef} className={styles.frame} {...(accountOpen ? { inert: '' } : {})}>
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
                {workspaceTools}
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
                tools={workspaceTools}
              />
            )}
          </div>
        </main>
        <SearchPanel />
      </div>
      <SettingsDialog />
      <Toast />
    </>
  )
}
