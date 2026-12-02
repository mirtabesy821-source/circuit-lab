import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import brandLogo from '../../assets/brand-logo.png'
import { useTranslate } from '../../i18n/index.js'
import {
  IconPanelLeftOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { setSiderCollapsed, useSettings } from '../../services/settings.js'
import { openAccount, useAccount } from '../../services/account.js'
import { groupSessions, type HistoryGrouping } from '../../services/chat/sessionGroups.js'
import { newChat, removeSession, useChatStore } from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

const GROUPING_STORAGE_KEY = 'circuit-lab-history-grouping'

const readInitialGrouping = (): HistoryGrouping => {
  try {
    const saved = localStorage.getItem(GROUPING_STORAGE_KEY)
    if (saved === 'time' || saved === 'topic' || saved === 'type') {
      return saved
    }
  } catch {
    // 忽略本地存储读取异常
  }
  return 'time'
}

/** 展开的侧边栏：名称与收起按钮、开启新对话、按时间/知识点/类型分组的会话列表、底部设置；移动端放在抽屉里，收起按钮关闭抽屉 */
export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const email = useAccount((state) => state.session?.email)
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const [now, setNow] = useState(Date.now)
  const [query, setQuery] = useState('')
  const [grouping, setGrouping] = useState<HistoryGrouping>(readInitialGrouping)
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const selectGrouping = (next: HistoryGrouping) => {
    setGrouping(next)
    setCollapsed(new Set())
    try {
      localStorage.setItem(GROUPING_STORAGE_KEY, next)
    } catch {
      // 忽略本地存储写入异常
    }
  }
  const basisText =
    grouping === 'time'
      ? t('historyBasisTime')
      : grouping === 'topic'
        ? t('historyBasisTopic')
        : t('historyBasisType')
  const groups = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    const matches = sessions.filter((session) =>
      (session.title || t('untitledChat')).toLocaleLowerCase().includes(term)
    )
    return groupSessions(matches, now, t, grouping, locale)
  }, [sessions, query, now, t, grouping, locale])
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  return (
    <div className={clsx(styles.sider, mobile && styles.mobile)}>
      <div className={styles.top}>
        <div className={styles.appName}>
          <img className={styles.brandMark} src={brandLogo} alt="" aria-hidden="true" />
          {t('appName')}
        </div>
        <IconButton
          size="m"
          icon={<IconPanelLeftOutline16 />}
          tooltip={t('collapseSiderbarButton')}
          tooltipPlacement="bottom"
          onClick={() => (mobile ? closeMobileSider() : setSiderCollapsed(true))}
        />
      </div>
      <button
        type="button"
        className={styles.newChat}
        onClick={() => {
          newChat()
          closeMobileSider()
        }}
      >
        <span className={styles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('newChat')}
      </button>
      <div className={styles.historyTools}>
        <div className={styles.historyHeading}>
          <h2>{t('workspaceHistory')}</h2>
        </div>
        <div className={styles.groupTabs} role="group" aria-label={t('historyGroup')}>
          {(
            [
              ['time', 'byTime'],
              ['topic', 'byTopic'],
              ['type', 'byType'],
            ] as const
          ).map(([mode, labelKey]) => (
            <button
              key={mode}
              type="button"
              className={styles.groupTab}
              aria-pressed={grouping === mode}
              onClick={() => selectGrouping(mode)}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
        <p className={styles.groupBasis}>{basisText}</p>
        <label className={styles.historySearch}>
          <IconSearchOutline16 />
          <input
            type="search"
            aria-label={t('historySearch')}
            placeholder={t('historySearch')}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setCollapsed(new Set())
            }}
          />
        </label>
      </div>
      <div className={styles.listWrap}>
        <div className={styles.list}>
          {groups.length === 0 && (
            <p className={styles.historyEmpty}>
              {t(query.trim() ? 'noHistoryMatch' : 'noHistoryYet')}
            </p>
          )}
          {groups.map((group) => (
            <div key={group.key} className={styles.section}>
              <button
                type="button"
                className={styles.sectionHeader}
                data-tone={group.tone}
                data-calendar={grouping === 'time' || undefined}
                aria-expanded={!collapsed.has(group.key)}
                onClick={() =>
                  setCollapsed((current) => {
                    const next = new Set(current)
                    if (next.has(group.key)) {
                      next.delete(group.key)
                    } else {
                      next.add(group.key)
                    }
                    return next
                  })
                }
              >
                <span className={styles.groupLabel}>
                  <span className={styles.groupDot} data-tone={group.tone} aria-hidden="true" />
                  <span className={styles.groupTitle}>{group.label}</span>
                </span>
                <span className={styles.groupMeta}>
                  <span className={styles.groupCount}>{group.sessions.length}</span>
                  <span className={styles.groupChevron} aria-hidden="true">
                    {collapsed.has(group.key) ? '▸' : '▾'}
                  </span>
                </span>
              </button>
              {!collapsed.has(group.key) &&
                group.sessions.map((session) => (
                  <SessionItem
                    key={session.id}
                    session={session}
                    fullTimestamp={grouping !== 'time'}
                    active={session.id === activeId}
                    onDelete={() => setDeleting(session)}
                  />
                ))}
            </div>
          ))}
        </div>
      </div>
      <div className={styles.bottom}>
        <button
          type="button"
          className={styles.account}
          onClick={openAccount}
          title={email || t('accountLogin')}
        >
          <span className={styles.avatar} aria-hidden="true" />
          <span className={styles.accountName}>{email || t('accountLogin')}</span>
        </button>
        <IconButton
          size="m"
          icon={<IconSettingsOutline16 />}
          tooltip={t('settings')}
          onClick={() => openSettings('general')}
        />
      </div>
      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteSessionWithFilesDescription')}
        </Modal>
      ) : null}
    </div>
  )
}

/** 移动端抽屉：浮在页面上方，点空白区域关闭。 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  if (!open) {
    return null
  }
  return (
    <>
      <div className={styles.drawerMask} onClick={closeMobileSider} />
      <div className={styles.drawer}>
        <Sider mobile />
      </div>
    </>
  )
}
