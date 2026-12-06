/** A bare host uses /v1. Keep explicit gateway paths and query parameters intact. */
export function customChatUrl(baseUrl: string): string {
  const url = new URL(baseUrl.trim())
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new TypeError('Invalid chat API URL')
  }
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = path.endsWith('/chat/completions') ? path : (path || '/v1') + '/chat/completions'
  return url.href
}
