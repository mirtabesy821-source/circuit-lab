import { useId, useRef } from 'react'
import { useTranslate } from '../../i18n/index.js'
import styles from '../../app/App.module.css'

const topics = ['Start', 'Inquiry', 'RealLab', 'Upload', 'Ask', 'Build', 'Read', 'Check', 'History'] as const

export function OperationGuide() {
  const t = useTranslate()
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  return (
    <>
      <button
        className={styles.guideButton}
        type="button"
        aria-label={t('operationGuide')}
        title={t('operationGuide')}
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.4" />
          <path
            d="M6.35 6.3a1.75 1.75 0 0 1 3.35.58c0 1.05-1.45 1.38-1.6 2.32"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <circle cx="8" cy="11.4" r="0.8" fill="currentColor" />
        </svg>
      </button>
      <dialog
        className={styles.guide}
        ref={dialog}
        aria-labelledby={heading}
        onClick={(e) => {
          if (e.target === dialog.current) {
            dialog.current.close()
          }
        }}
      >
        <header>
          <h2 id={heading}>{t('operationGuide')}</h2>
          <button type="button" onClick={() => dialog.current?.close()}>
            {t('close')}
          </button>
        </header>
        <div>
          {topics.map((topic) => (
            <section key={topic}>
              <h3>{t(`guide${topic}`)}</h3>
              <p>{t(`guide${topic}Text`)}</p>
            </section>
          ))}
        </div>
      </dialog>
    </>
  )
}
