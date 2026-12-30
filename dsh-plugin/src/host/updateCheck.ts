import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

declare const __IR_PLUGIN_VERSION__: string | undefined

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/
const UPDATE_TIMEOUT_MS = 5000
const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000
const DEFAULT_ERROR_TTL_MS = 5 * 60 * 1000
const MAX_MANIFEST_BYTES = 16 * 1024

export interface PluginUpdateManifest {
  readonly name: string
  readonly version: string
  readonly url: string
  readonly latestUrl: string | null
  readonly sha512: string | null
  readonly publishedAt: string | null
  readonly commit: string | null
  readonly notes: string | null
}

export interface PluginUpdateResponse {
  readonly currentVersion: string
  readonly latestVersion: string | null
  readonly updateAvailable: boolean
  readonly downloadUrl: string | null
  readonly latestUrl: string | null
  readonly sha512: string | null
  readonly publishedAt: string | null
  readonly commit: string | null
  readonly notes: string | null
  readonly checkedAt: number
  readonly error: string | null
}

export interface PluginUpdateCheckerOptions {
  readonly baseUrl: string
  readonly allowLoopbackHttp?: boolean
  readonly currentVersion?: string
  readonly fetchImpl?: typeof fetch
  readonly cacheTtlMs?: number
  readonly errorTtlMs?: number
  readonly now?: () => number
}

function readPackageJsonVersion(): string {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url))
    for (const rel of ['../../package.json', '../package.json']) {
      const candidate = path.resolve(dir, rel)
      if (!fs.existsSync(candidate)) continue
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { name?: unknown; version?: unknown }
      if (parsed.name === 'dsh-plugin-infinite-reader' && typeof parsed.version === 'string' && SEMVER_RE.test(parsed.version)) {
        return parsed.version
      }
    }
  } catch {
    /* ignore */
  }
  return '0.0.0'
}

export function getCurrentPluginVersion(): string {
  if (typeof __IR_PLUGIN_VERSION__ === 'string' && SEMVER_RE.test(__IR_PLUGIN_VERSION__)) {
    return __IR_PLUGIN_VERSION__
  }
  return readPackageJsonVersion()
}

/** Strict semver comparator returning >0 when a > b, <0 when a < b, 0 when equal. */
export function compareSemver(a: string, b: string): number {
  const ma = SEMVER_RE.exec(a.trim())
  const mb = SEMVER_RE.exec(b.trim())
  if (!ma || !mb) return 0
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i])
    if (diff !== 0) return diff
  }
  const pa = ma[4]
  const pb = mb[4]
  if (pa === pb) return 0
  if (!pa) return 1
  if (!pb) return -1
  const partsA = pa.split('.')
  const partsB = pb.split('.')
  const len = Math.max(partsA.length, partsB.length)
  for (let i = 0; i < len; i++) {
    const sa = partsA[i]
    const sb = partsB[i]
    if (sa === undefined) return -1
    if (sb === undefined) return 1
    if (sa === sb) continue
    const na = /^\d+$/.test(sa)
    const nb = /^\d+$/.test(sb)
    if (na && nb) return Number(sa) - Number(sb)
    if (na) return -1
    if (nb) return 1
    return sa < sb ? -1 : 1
  }
  return 0
}

function isAllowedTarballUrl(raw: unknown, expectedOrigin: string, allowLoopbackHttp: boolean): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 512) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.origin !== expectedOrigin) return null
  if (parsed.protocol !== 'https:' && !(allowLoopbackHttp && parsed.protocol === 'http:')) return null
  if (!parsed.pathname.endsWith('.tgz') || parsed.pathname.includes('..') || parsed.pathname.includes('\\')) return null
  if (parsed.username || parsed.password) return null
  return parsed.toString()
}

export function validateUpdateManifest(
  raw: unknown,
  expectedBaseUrl: string,
  allowLoopbackHttp = false,
): PluginUpdateManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  let expectedOrigin: string
  try {
    expectedOrigin = new URL(expectedBaseUrl).origin
  } catch {
    return null
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.version !== 'string' || !SEMVER_RE.test(obj.version.trim())) return null
  const version = obj.version.trim()
  const url = isAllowedTarballUrl(obj.url, expectedOrigin, allowLoopbackHttp)
  if (!url) return null
  const latestUrl = isAllowedTarballUrl(obj.latestUrl, expectedOrigin, allowLoopbackHttp)
  const sha512 = typeof obj.sha512 === 'string' && /^sha512-[A-Za-z0-9+/=]{80,100}$/.test(obj.sha512.trim())
    ? obj.sha512.trim()
    : null
  const publishedAt = typeof obj.publishedAt === 'string' && obj.publishedAt.length <= 64
    ? obj.publishedAt.trim()
    : null
  const commit = typeof obj.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(obj.commit.trim())
    ? obj.commit.trim().slice(0, 12)
    : null
  const notes = typeof obj.notes === 'string' && obj.notes.trim()
    ? obj.notes.trim().slice(0, 1000)
    : null
  return {
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 120) : 'dsh-plugin-infinite-reader',
    version,
    url,
    latestUrl,
    sha512,
    publishedAt,
    commit,
    notes,
  }
}

/**
 * Checks the configured Infinite Reader origin for a newer prebuilt plugin tarball
 * (`/downloads/dsh-plugin-latest.json`). Never sends credentials and caches results
 * in memory so ordinary sidebar switches incur zero network overhead.
 */
export class PluginUpdateChecker {
  private readonly baseUrl: string
  private readonly allowLoopbackHttp: boolean
  private readonly currentVersion: string
  private readonly fetchImpl: typeof fetch
  private readonly cacheTtlMs: number
  private readonly errorTtlMs: number
  private readonly now: () => number
  private cached: { expiresAt: number; value: PluginUpdateResponse } | null = null
  private inFlight: Promise<PluginUpdateResponse> | null = null

  constructor(options: PluginUpdateCheckerOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.allowLoopbackHttp = Boolean(options.allowLoopbackHttp)
    this.currentVersion = options.currentVersion ?? getCurrentPluginVersion()
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.errorTtlMs = options.errorTtlMs ?? DEFAULT_ERROR_TTL_MS
    this.now = options.now ?? (() => Date.now())
  }

  async check(force = false, signal?: AbortSignal): Promise<PluginUpdateResponse> {
    const ts = this.now()
    if (!force && this.cached && ts < this.cached.expiresAt) {
      return this.cached.value
    }
    if (!force && this.inFlight) {
      return this.inFlight
    }
    const task = this.fetchManifest(signal).finally(() => {
      if (this.inFlight === task) this.inFlight = null
    })
    if (!force) this.inFlight = task
    return task
  }

  private async fetchManifest(signal?: AbortSignal): Promise<PluginUpdateResponse> {
    const checkedAt = this.now()
    const base: PluginUpdateResponse = {
      currentVersion: this.currentVersion,
      latestVersion: null,
      updateAvailable: false,
      downloadUrl: null,
      latestUrl: null,
      sha512: null,
      publishedAt: null,
      commit: null,
      notes: null,
      checkedAt,
      error: null,
    }
    const timeoutSignal = AbortSignal.timeout(UPDATE_TIMEOUT_MS)
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/downloads/dsh-plugin-latest.json`, {
        method: 'GET',
        headers: { accept: 'application/json', 'cache-control': 'no-cache' },
        redirect: 'error',
        signal: combined,
      })
      if (res.status === 404) {
        const result = { ...base, error: 'manifest_not_found' }
        this.cached = { expiresAt: checkedAt + this.errorTtlMs, value: result }
        return result
      }
      if (!res.ok) {
        const result = { ...base, error: `http_${res.status}` }
        this.cached = { expiresAt: checkedAt + this.errorTtlMs, value: result }
        return result
      }
      const text = await res.text()
      if (text.length > MAX_MANIFEST_BYTES) {
        const result = { ...base, error: 'manifest_too_large' }
        this.cached = { expiresAt: checkedAt + this.errorTtlMs, value: result }
        return result
      }
      const manifest = validateUpdateManifest(JSON.parse(text), this.baseUrl, this.allowLoopbackHttp)
      if (!manifest) {
        const result = { ...base, error: 'invalid_manifest' }
        this.cached = { expiresAt: checkedAt + this.errorTtlMs, value: result }
        return result
      }
      const updateAvailable = compareSemver(manifest.version, this.currentVersion) > 0
      const result: PluginUpdateResponse = {
        currentVersion: this.currentVersion,
        latestVersion: manifest.version,
        updateAvailable,
        downloadUrl: manifest.url,
        latestUrl: manifest.latestUrl,
        sha512: manifest.sha512,
        publishedAt: manifest.publishedAt,
        commit: manifest.commit,
        notes: manifest.notes,
        checkedAt,
        error: null,
      }
      this.cached = { expiresAt: checkedAt + this.cacheTtlMs, value: result }
      return result
    } catch (err) {
      if (signal?.aborted) throw err
      const result = { ...base, error: err instanceof Error ? err.message.slice(0, 160) : 'update_check_failed' }
      this.cached = { expiresAt: checkedAt + this.errorTtlMs, value: result }
      return result
    }
  }
}
