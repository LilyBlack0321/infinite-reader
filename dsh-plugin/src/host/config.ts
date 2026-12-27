import { HarnessError } from '@deepseek-ai/dsh-error'
import { DEFAULT_BASE_URL, type PluginConfig } from '../types.ts'

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h === '::1' || h === '127.0.0.1' || h.startsWith('127.')
}

/** Validate and normalize the hosted Infinite Reader origin (HTTPS required unless loopback dev is enabled). */
export function resolveBaseOrigin(raw: string | undefined, allowLoopbackHttp: boolean): string {
  const candidate = (raw ?? DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch (cause) {
    throw new HarnessError(`Invalid Infinite Reader baseUrl: "${candidate}"`, 'INVALID_CONFIG', { cause })
  }
  if (parsed.username || parsed.password) {
    throw new HarnessError('Infinite Reader baseUrl must not contain embedded credentials.', 'INVALID_CONFIG')
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new HarnessError('Infinite Reader baseUrl must be an origin without a path.', 'INVALID_CONFIG')
  }
  if (parsed.search || parsed.hash) {
    throw new HarnessError('Infinite Reader baseUrl must not contain query or hash components.', 'INVALID_CONFIG')
  }
  if (parsed.protocol === 'https:') {
    return parsed.origin
  }
  if (parsed.protocol === 'http:' && allowLoopbackHttp && isLoopbackHostname(parsed.hostname)) {
    return parsed.origin
  }
  throw new HarnessError(
    `Infinite Reader baseUrl must use https:// (got "${parsed.origin}"). Set allowLoopbackHttp: true only for local loopback dev.`,
    'INVALID_CONFIG',
  )
}

export function resolvePluginConfig(raw: Partial<PluginConfig> | undefined): PluginConfig {
  const allowLoopbackHttp = Boolean(raw?.allowLoopbackHttp)
  const baseUrl = resolveBaseOrigin(raw?.baseUrl, allowLoopbackHttp)
  const timeout = raw?.requestTimeoutMs ?? 30_000
  if (!Number.isFinite(timeout) || timeout < 1000 || timeout > 300_000) {
    throw new HarnessError('Infinite Reader requestTimeoutMs must be between 1000 and 300000.', 'INVALID_CONFIG')
  }
  const cacheEnabled = raw?.cacheEnabled ?? true
  const maxCacheMb = raw?.maxCacheMb ?? 1024
  if (!Number.isFinite(maxCacheMb) || maxCacheMb < 64 || maxCacheMb > 10_240) {
    throw new HarnessError('Infinite Reader maxCacheMb must be between 64 and 10240.', 'INVALID_CONFIG')
  }
  const localAiMode = raw?.localAiMode === 'cloud' ? 'cloud' : 'dsh'
  return {
    baseUrl,
    allowLoopbackHttp,
    requestTimeoutMs: Math.floor(timeout),
    cacheEnabled: Boolean(cacheEnabled),
    maxCacheMb: Math.floor(maxCacheMb),
    localAiMode,
  }
}
