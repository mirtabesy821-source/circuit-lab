import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { VoiceCanvasAction } from '../experiment/voiceCanvasAction.js'
import { XiaoluActor, type XiaoluPose } from './XiaoluActor.js'
import styles from './XiaoluCompanion.module.css'

type Props = {
  host: HTMLElement
  action?: VoiceCanvasAction
  pose: XiaoluPose
  panelId: string
  expanded: boolean
  disabled: boolean
  onClick: () => void
}

export function XiaoluCompanion({
  host,
  action,
  pose,
  panelId,
  expanded,
  disabled,
  onClick,
}: Props) {
  const t = useTranslate()
  const origin = useRef<HTMLSpanElement>(null)
  const [offset, setOffset] = useState<{ x: number; y: number }>()
  useLayoutEffect(() => {
    if (!action?.partId) {
      setOffset(undefined)
      return
    }
    const selector = `[data-canvas-sheet] [data-graph-index="${action.graphIndex}"] [data-part="${CSS.escape(action.partId)}"]`
    const measure = () => {
      const dock = origin.current
      if (!dock) {
        return
      }
      const bounds = host.getBoundingClientRect()
      const base = dock.getBoundingClientRect()
      // In comparison view the same component is drawn twice. Point to a visible copy.
      for (const part of host.parentElement?.querySelectorAll(selector) ?? []) {
        const rect = part.getBoundingClientRect()
        const cx = rect.left + rect.width / 2
        const cy = rect.top + rect.height / 2
        if (
          !rect.width ||
          !rect.height ||
          cx < bounds.left ||
          cx > bounds.right ||
          cy < bounds.top ||
          cy > bounds.bottom
        ) {
          continue
        }
        const left = rect.right + base.width <= bounds.right ? rect.right : rect.left - base.width
        const x = Math.max(bounds.left, Math.min(left, bounds.right - base.width)) - base.left
        const y =
          Math.max(bounds.top, Math.min(cy - base.height / 2, bounds.bottom - base.height)) -
          base.top
        setOffset((last) => (last?.x === x && last.y === y ? last : { x, y }))
        return
      }
      setOffset(undefined)
    }
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(host)
    window.addEventListener('scroll', measure, true)
    return () => {
      resize.disconnect()
      window.removeEventListener('scroll', measure, true)
    }
  }, [action, host])

  return (
    <button
      type="button"
      className={styles.button}
      aria-label={t('xiaoluTalk')}
      title={t('xiaoluTalk')}
      aria-expanded={expanded}
      aria-controls={panelId}
      disabled={disabled}
      onClick={onClick}
    >
      <span className={styles.origin} ref={origin}>
        <span
          className={styles.sprite}
          data-visiting={Boolean(offset) || undefined}
          style={
            offset
              ? ({ '--travel-x': offset.x + 'px', '--travel-y': offset.y + 'px' } as CSSProperties)
              : undefined
          }
        >
          <XiaoluActor pose={action ? 'working' : pose} />
        </span>
      </span>
      <span className={styles.name}>{t('xiaoluName')}</span>
    </button>
  )
}
