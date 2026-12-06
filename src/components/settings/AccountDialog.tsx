import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  moveLocalKey,
  removeAccountKey,
  sendCode,
  signIn,
  signOut,
  useAccount,
} from '../../services/account.js'
import { getLocalApiKey, useSettings } from '../../services/settings.js'
import { Modal } from '../base/Modal.js'
import { Button } from '../base/Button.js'
import { openSettings } from './settingsDialogState.js'
import './account.css'

export function AccountDialog() {
  const open = useAccount((state) => state.open)
  return open ? <AccountForm /> : null
}

function AccountForm() {
  const t = useTranslate()
  const session = useAccount((state) => state.session)
  const hasKey = useSettings((state) => Boolean(state.apiKey))
  const [register, setRegister] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [verificationId, setVerificationId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const close = () => useAccount.setState({ open: false })
  const run = async (action: () => Promise<void>) => {
    if (busy) {
      return
    }
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={session ? t('accountDetails') : t(register ? 'accountRegister' : 'accountLogin')}
      closable
      onClose={() => {
        if (!busy) {
          close()
        }
      }}
    >
      <form
        className="circuit-account-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (session) {
            return
          }
          void run(async () => {
            if (register && !verificationId) {
              setVerificationId(await sendCode(email.trim()))
            } else {
              await signIn(
                email.trim(),
                password,
                register ? { id: verificationId, code: code.trim() } : undefined
              )
              setPassword('')
              setCode('')
            }
          })
        }}
      >
        {session ? (
          <>
            <strong>{session.email}</strong>
            <p role="status">{t(hasKey ? 'accountKeyReady' : 'accountKeyEmpty')}</p>
            <Button
              disabled={busy}
              onClick={() => {
                close()
                openSettings('accountKey')
              }}
            >
              {t(hasKey ? 'apiKeyEdit' : 'accountAddKey')}
            </Button>
            {!hasKey && getLocalApiKey() && (
              <Button
                disabled={busy}
                variant="outlined"
                onClick={() => void run(() => moveLocalKey(session))}
              >
                {t('accountMoveKey')}
              </Button>
            )}
            {hasKey && (
              <Button
                disabled={busy}
                variant="dangerOutlined"
                onClick={() => {
                  if (confirmRemove) {
                    void run(async () => {
                      await removeAccountKey(session)
                      setConfirmRemove(false)
                    })
                  } else {
                    setConfirmRemove(true)
                  }
                }}
              >
                {t(confirmRemove ? 'accountConfirmRemove' : 'accountRemoveKey')}
              </Button>
            )}
            <Button
              disabled={busy}
              variant="outlined"
              onClick={() =>
                void run(async () => {
                  await signOut()
                  close()
                })
              }
            >
              {t('accountLogout')}
            </Button>
          </>
        ) : (
          <>
            <p>{t('accountIntro')}</p>
            <label>
              {t('accountEmail')}
              <input
                required
                type="email"
                autoComplete="username"
                value={email}
                disabled={busy}
                onChange={(e) => {
                  setEmail(e.target.value)
                  setVerificationId('')
                  setCode('')
                }}
              />
            </label>
            <label>
              {t('accountPassword')}
              <input
                required
                type="password"
                autoComplete={register ? 'new-password' : 'current-password'}
                value={password}
                minLength={register ? 8 : undefined}
                disabled={busy}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            {register && verificationId && (
              <>
                <p role="status">{t('accountCodeSent')}</p>
                <label>
                  {t('accountCode')}
                  <input
                    required
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={code}
                    disabled={busy}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </label>
                <Button
                  disabled={busy}
                  variant="outlined"
                  onClick={() =>
                    void run(async () => {
                      setVerificationId(await sendCode(email.trim()))
                      setCode('')
                    })
                  }
                >
                  {t('accountSendCode')}
                </Button>
              </>
            )}
            <Button type="submit" disabled={busy}>
              {t(
                busy
                  ? 'accountWorking'
                  : !register
                    ? 'accountLogin'
                    : !verificationId
                      ? 'accountSendCode'
                      : 'accountRegister'
              )}
            </Button>
            <Button
              variant="outlined"
              disabled={busy}
              onClick={() => {
                setRegister(!register)
                setError('')
                setVerificationId('')
                setCode('')
                setPassword('')
              }}
            >
              {t(register ? 'accountExisting' : 'accountNew')}
            </Button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
    </Modal>
  )
}
