let cachedEmbedded: boolean | null = null

/** True when this page was loaded inside a DeepSeek Harness iframe via `?embed=dsh`. */
export function isDshEmbedded(): boolean {
  if (cachedEmbedded !== null) return cachedEmbedded
  if (typeof window === 'undefined' || window.parent === window) {
    cachedEmbedded = false
    return false
  }
  try {
    cachedEmbedded = new URLSearchParams(window.location.search).get('embed') === 'dsh'
  } catch {
    cachedEmbedded = false
  }
  return cachedEmbedded
}

/**
 * Ask the hosting DeepSeek Harness panel to open its native email-OTP login modal
 * so the Bearer token is stored in DSH credentials instead of an iframe cookie.
 */
export function requestDshHostLogin(): boolean {
  if (!isDshEmbedded()) return false
  window.parent.postMessage({ source: 'infinite-reader', type: 'request-login' }, '*')
  return true
}
