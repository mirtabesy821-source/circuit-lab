import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { setCustomProvider, type CustomProvider } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { showToast } from '../base/toastState.js'
import styles from './Settings.module.css'

export function CustomProviderForm({
  draft,
  onChange,
}: {
  draft: CustomProvider
  onChange: (profile: CustomProvider) => void
}) {
  const t = useTranslate()
  const [invalidAddress, setInvalidAddress] = useState(false)

  return (
    <form
      className={styles.cell}
      onSubmit={(event) => {
        event.preventDefault()
        try {
          setCustomProvider(draft)
        } catch (error) {
          if (!(error instanceof TypeError)) {
            throw error
          }
          setInvalidAddress(true)
          return
        }
        setInvalidAddress(false)
        showToast({ key: 'customProviderSaved' })
      }}
    >
      <div className={styles.apiKey}>
        <p className={styles.description}>{t('customProviderHint')}</p>
        <label>
          {t('customProviderAddress')}
          <span className={styles.apiKeyInput}>
            <input
              type="url"
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="https://api.example.com/v1"
              value={draft.baseUrl}
              aria-invalid={invalidAddress || undefined}
              onChange={(event) => {
                setInvalidAddress(false)
                onChange({ ...draft, baseUrl: event.target.value, apiKey: '' })
              }}
            />
          </span>
        </label>
        {invalidAddress && (
          <div role="alert" className={styles.error}>
            {t('customProviderInvalidAddress')}
          </div>
        )}
        <label>
          {t('customProviderModel')}
          <span className={styles.apiKeyInput}>
            <input
              required
              autoComplete="off"
              spellCheck={false}
              value={draft.model}
              onChange={(event) => onChange({ ...draft, model: event.target.value })}
            />
          </span>
        </label>
        <label>
          {t('customProviderKey')}
          <span className={styles.apiKeyInput}>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={draft.apiKey}
              onChange={(event) => onChange({ ...draft, apiKey: event.target.value })}
            />
          </span>
        </label>
        <div>
          <Button type="submit" size="m" disabled={!draft.model.trim() || !draft.baseUrl.trim()}>
            {t('customProviderSave')}
          </Button>
        </div>
      </div>
    </form>
  )
}
