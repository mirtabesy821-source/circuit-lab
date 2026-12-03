const site = 'https://5km5k6.gicp.fun'
const starts = Date.parse('2026-12-02T16:00:00Z')
const ends = Date.parse('2026-12-03T16:00:00Z')

export const trialGateway = 'https://strong-dormouse-d9f7ezk93f481fbf-1529811017.ap-shanghai.app.tcloudbase.com/circuit-trial'
export const isTrialSite = () => globalThis.location?.origin === site

export function usesHostedTrial(apiKey: string | null) {
  const now = Date.now()
  return !apiKey && isTrialSite() && starts <= now && now < ends
}

export const isTrialFile = (id: string) => id.startsWith('file-trial-')
