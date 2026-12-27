export interface IrAppConfig {
  readonly appBase?: string
  readonly apiBase?: string
  readonly assetBase?: string
  readonly embed?: 'dsh' | 'dsh-same-origin'
}

let cachedQueryEmbedded: boolean | null = null

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '')
}

/** Optional runtime configuration injected by the DSH same-origin proxy HTML shell. */
export function getIrAppConfig(): IrAppConfig {
  if (typeof globalThis === 'undefined') return {}
  const raw = (globalThis as { __IR_APP_CONFIG__?: unknown }).__IR_APP_CONFIG__
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as IrAppConfig
}

/** True when served from DSH's same-origin proxy (e.g. `/api/infinite-reader/app/*`). */
export function isDshSameOriginEmbedded(): boolean {
  return getIrAppConfig().embed === 'dsh-same-origin'
}

/** True when running inside a DeepSeek Harness iframe (either `?embed=dsh` or same-origin proxy). */
export function isDshEmbedded(): boolean {
  if (typeof window === 'undefined' || window.parent === window) return false
  const cfg = getIrAppConfig()
  if (cfg.embed === 'dsh' || cfg.embed === 'dsh-same-origin') return true
  if (cachedQueryEmbedded !== null) return cachedQueryEmbedded
  try {
    cachedQueryEmbedded = new URLSearchParams(window.location.search).get('embed') === 'dsh'
  } catch {
    cachedQueryEmbedded = false
  }
  return cachedQueryEmbedded
}

export function apiUrl(path: string): string {
  const base = trimTrailingSlash(getIrAppConfig().apiBase || '/api')
  return `${base}${path}`
}

export function assetUrl(path: string): string {
  const raw = getIrAppConfig().assetBase
  if (!raw) return path
  const base = trimTrailingSlash(raw)
  return `${base}${path.startsWith('/') ? path : `/${path}`}`
}

export function appBasePath(): string {
  const raw = getIrAppConfig().appBase
  return raw ? trimTrailingSlash(raw) : ''
}

export function stripAppBase(pathname: string): string {
  const base = appBasePath()
  if (!base) return pathname
  if (pathname === base || pathname === `${base}/`) return '/'
  if (pathname.startsWith(`${base}/`)) return pathname.slice(base.length) || '/'
  return pathname
}

export function withAppBase(path: string): string {
  const base = appBasePath()
  if (!base) return path
  if (!path.startsWith('/') || path === base || path.startsWith(`${base}/`)) return path
  return `${base}${path}`
}

/**
 * Ask the hosting DeepSeek Harness panel to open its native email-OTP login modal
 * so the Bearer token is stored in DSH credentials instead of an iframe cookie.
 */
export function requestDshHostLogin(): boolean {
  if (!isDshEmbedded()) return false
  const targetOrigin = isDshSameOriginEmbedded() ? window.location.origin : '*'
  window.parent.postMessage({ source: 'infinite-reader', type: 'request-login' }, targetOrigin)
  return true
}

/** Ask the hosting DeepSeek Harness panel to revoke the stored Bearer session. */
export function requestDshHostLogout(): boolean {
  if (!isDshSameOriginEmbedded() || typeof window === 'undefined' || window.parent === window) return false
  window.parent.postMessage({ source: 'infinite-reader', type: 'request-logout' }, window.location.origin)
  return true
}
