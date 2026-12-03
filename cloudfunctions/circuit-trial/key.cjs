const rpc = 'https://strong-dormouse-d9f7ezk93f481fbf.api.tcloudbasegateway.com/v1/rdb/rest/rpc/circuit_trial_read'

async function readTrialKey() {
  const { TRIAL_SLOT, TRIAL_PAD, RDB_PUBLIC_KEY } = process.env
  if (!TRIAL_SLOT || !TRIAL_PAD || !RDB_PUBLIC_KEY) throw new Error('Trial storage is not configured')
  const response = await fetch(rpc, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + RDB_PUBLIC_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_slot: TRIAL_SLOT }),
    signal: AbortSignal.timeout(8000),
    redirect: 'error',
  })
  if (!response.ok) throw new Error('Trial storage request failed (' + response.status + ')')
  const body = await response.text()
  const sealed = body === '' ? null : JSON.parse(body)
  if (sealed === null) return null
  if (typeof sealed !== 'string' || !/^(?:[a-f0-9]{2})+$/.test(sealed) || sealed.length !== TRIAL_PAD.length) {
    throw new Error('Invalid trial credential')
  }
  // The database deletes the ciphertext at expiry. The random pad is used for exactly one credential.
  const value = Buffer.from(sealed, 'hex')
  const pad = Buffer.from(TRIAL_PAD, 'hex')
  for (let i = 0; i < value.length; i++) value[i] ^= pad[i]
  try {
    return value.toString('ascii')
  } finally {
    value.fill(0)
    pad.fill(0)
  }
}

module.exports = { readTrialKey }
