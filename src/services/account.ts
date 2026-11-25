import { create } from 'zustand'
import { getLocalApiKey, setApiKey, useSettings } from './settings.js'

const env = 'strong-dormouse-d9f7ezk93f481fbf'
const gateway = `https://${env}.api.tcloudbasegateway.com`
export const accountUrl = `https://${env}-1529811017.tcloudbaseapp.com/circuit-account/index.html`
export const accountHost = () =>
  location.origin === new URL(accountUrl).origin ||
  location.hostname === `circuit-account-${env}.webapps.tcloudbase.com`
// CloudBase's public client identifier. Database access requires a user's access token.
const publishableKey =
  'eyJhbGciOiJSUzI1NiIsImtpZCI6IjU4ZjhiN2M2LTE4YWYtNDVkZS04YTEzLTJiNjgwNDRiN2I1MCJ9.eyJpc3MiOiJodHRwczovL3N0cm9uZy1kb3Jtb3VzZS1kOWY3ZXprOTNmNDgxZmJmLmFwLXNoYW5naGFpLnRjYi1hcGkudGVuY2VudGNsb3VkYXBpLmNvbSIsInN1YiI6ImFub24iLCJhdWQiOiJzdHJvbmctZG9ybW91c2UtZDlmN2V6azkzZjQ4MWZiZiIsImV4cCI6NDA5OTI5MDE0MywiaWF0IjoxNzk1NjA2OTQzLCJub25jZSI6ImN2TU5jb2dYU3gyYnBmUm9Dd19jMkEiLCJhdF9oYXNoIjoiY3ZNTmNvZ1hTeDJicGZSb0N3X2MyQSIsIm5hbWUiOiJBbm9ueW1vdXMiLCJzY29wZSI6ImFub255bW91cyIsInByb2plY3RfaWQiOiJzdHJvbmctZG9ybW91c2UtZDlmN2V6azkzZjQ4MWZiZiIsIm1ldGEiOnsicGxhdGZvcm0iOiJQdWJsaXNoYWJsZUtleSJ9LCJyb2xlIjoiYW5vbiIsImlzX2Fub255bW91cyI6dHJ1ZSwiYXBwX21ldGFkYXRhIjp7InByb3ZpZGVyIjoiYW5vbnltb3VzIiwicHJvdmlkZXJzIjpbImFub255bW91cyJdfSwidXNlcl9tZXRhZGF0YSI6eyJuYW1lIjoiQW5vbnltb3VzIn0sInVzZXJfdHlwZSI6IiIsImNsaWVudF90eXBlIjoiY2xpZW50X3VzZXIiLCJpc19zeXN0ZW1fYWRtaW4iOmZhbHNlfQ.F7xMZBJlOztsfkvI6a-aMyNTIa0xvnF0WGSgQNh88jWh-SmFJzq-inn8glRUcjsAeKcSR49i4S28whqZbaaP3GeG0rIDf9UDUGOuF0eeKxsbHRUgmtZbQOHH_str9qUJ1yVQergVXeYwP3EuUqyhiESo-CrCcvNEtOu-3bR6wVvcYmMd8lhMMMFpMCbgsRm56cyW1drgfNy6IyNQgeOQudd7OPnB01btxHjtpccvJiaDYBTUKWJy1VHP3Y6iwiayhPwya2Kb-hNL8mSOvSWxycc2E_rP_4XfhjYdYFSPrQyMeDjQqtutQXPPya0bsLvflyrxJaXm8zcVejct0HWQtg'
const vault = '/v1/rdb/rest/circuit_key_vault'
type Session = { id: string; email: string; token: string; key: CryptoKey }
export const useAccount = create(() => ({
  session: null as Session | null,
  open: accountHost(),
}))
export function openAccount() {
  if (accountHost()) {
    useAccount.setState({ open: true })
  } else {
    window.open(accountUrl, '_blank', 'noopener,noreferrer')
  }
}

async function request<T>(
  path: string,
  method: string,
  body?: unknown,
  token = publishableKey,
  prefer?: string
): Promise<T> {
  const response = await fetch(gateway + path, {
    method,
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(25000),
    headers: {
      Authorization: 'Bearer ' + token,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new Error(
      error.error_description || error.message || error.error || `CloudBase HTTP ${response.status}`
    )
  }
  const content = await response.text()
  return JSON.parse(content || 'null')
}

export async function sendCode(email: string) {
  const data = await request<{ verification_id: string }>('/auth/v1/verification', 'POST', {
    email,
    target: 'ANY',
  })
  if (!data.verification_id) {
    throw new Error('未取得邮箱验证凭证，请重新发送验证码。')
  }
  return data.verification_id
}

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const decode = (text: string) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0))
const utf8 = new TextEncoder()
async function deriveKey(password: string, id: string) {
  const input = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: utf8.encode('circuit-lab:v1:' + id),
      iterations: 600000,
      hash: 'SHA-256',
    },
    input,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

export async function signIn(
  email: string,
  password: string,
  verification?: { id: string; code: string }
) {
  let path = '/auth/v1/signin'
  let body: Record<string, string> = { username: email, password }
  if (verification) {
    const data = await request<{ verification_token: string }>(
      '/auth/v1/verification/verify',
      'POST',
      { verification_id: verification.id, verification_code: verification.code }
    )
    if (!data.verification_token) {
      throw new Error('邮箱验证码无效，请重新验证。')
    }
    path = '/auth/v1/signup'
    body = { email, password, verification_token: data.verification_token }
  }
  const auth = await request<{ access_token: string; sub: string }>(path, 'POST', body)
  if (!auth.access_token || !auth.sub) {
    throw new Error('登录响应缺少账号凭证，请重试。')
  }
  const session = {
    id: auth.sub,
    email,
    token: auth.access_token,
    key: await deriveKey(password, auth.sub),
  }
  const rows = await request<{ iv: string; ciphertext: string }[]>(
    vault + '?select=iv,ciphertext&owner_id=eq.' + encodeURIComponent(session.id),
    'GET',
    undefined,
    session.token
  )
  if (!Array.isArray(rows) || rows.length > 1) {
    throw new Error('账号密钥记录无效。')
  }
  const row = rows[0]
  const apiKey = row
    ? new TextDecoder().decode(
        await crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: decode(row.iv),
            additionalData: utf8.encode(session.id),
          },
          session.key,
          decode(row.ciphertext)
        )
      )
    : null
  useSettings.setState({ apiKey })
  useAccount.setState({ session })
}

export async function saveVerifiedKey(value: string, session: Session | null) {
  if (useAccount.getState().session !== session) {
    throw new Error('账号已切换，请重新保存。')
  }
  if (!session) {
    return setApiKey(value)
  }
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8.encode(session.id) },
    session.key,
    utf8.encode(value)
  )
  await request(
    vault + '?on_conflict=owner_id',
    'POST',
    { owner_id: session.id, iv: encode(iv), ciphertext: encode(new Uint8Array(encrypted)) },
    session.token,
    'resolution=merge-duplicates,return=minimal'
  )
  if (useAccount.getState().session === session) {
    useSettings.setState({ apiKey: value })
  }
}

export async function signOut() {
  const session = useAccount.getState().session
  useAccount.setState({ session: null })
  useSettings.setState({ apiKey: getLocalApiKey() })
  if (session) {
    await request('/auth/v1/user/signout', 'POST', {}, session.token)
  }
}

export async function moveLocalKey(session: Session) {
  const local = getLocalApiKey()
  if (!local) {
    throw new Error('本机没有可同步的 Key。')
  }
  await saveVerifiedKey(local, session)
  if (useAccount.getState().session === session && getLocalApiKey() === local) {
    setApiKey(null)
    useSettings.setState({ apiKey: local })
  }
}

export async function removeAccountKey(session: Session) {
  await request(
    vault + '?owner_id=eq.' + encodeURIComponent(session.id),
    'DELETE',
    undefined,
    session.token
  )
  if (useAccount.getState().session === session) {
    useSettings.setState({ apiKey: null })
  }
}
