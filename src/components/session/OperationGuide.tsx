import { useId, useRef } from 'react'
import { useTranslate } from '../../i18n/index.js'
import styles from '../../app/App.module.css'

const topics = ['Start', 'Upload', 'Ask', 'Build', 'Read', 'Check', 'History'] as const

export function OperationGuide() {
  const t = useTranslate()
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  return (
    <>
      <button
        className={styles.guideButton}
        type="button"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        {t('operationGuide')}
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
