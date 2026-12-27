import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export interface CacheEntryMeta {
  readonly status: number
  readonly headers: Record<string, string>
  readonly size: number
  readonly storedAt: number
  lastAccessAt: number
  readonly etag?: string
  readonly immutable?: boolean
}

export interface CachedEntry {
  readonly meta: CacheEntryMeta
  readonly bodyPath: string
}

export interface CacheStats {
  readonly enabled: boolean
  readonly totalBytes: number
  readonly assetBytes: number
  readonly userBytes: number
  readonly shellBytes: number
  readonly entryCount: number
  readonly maxBytes: number
}

export interface ByteRange {
  readonly start: number
  readonly end: number
}

export interface DiskCacheOptions {
  readonly rootDir: string
  readonly enabled?: boolean
  readonly maxBytes?: number
  readonly maxEntryBytes?: number
}

const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024 // 1 GiB
const DEFAULT_MAX_ENTRY_BYTES = 100 * 1024 * 1024 // 100 MiB
const IMMUTABLE_CHUNK_RE = /\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(?:js|mjs|css|webp|png|jpg|jpeg|woff2?|svg|wasm)$/i

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex')
}

export function defaultCacheRoot(dshHomePath?: (...segments: string[]) => string): string {
  if (typeof dshHomePath === 'function') {
    return dshHomePath('cache', 'infinite-reader')
  }
  const home = process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh')
  return path.join(home, 'cache', 'infinite-reader')
}

export function isImmutableAssetKey(assetPath: string, cacheControl?: string): boolean {
  if (cacheControl && /\bimmutable\b/i.test(cacheControl)) return true
  return IMMUTABLE_CHUNK_RE.test(assetPath)
}

/** Parse a single closed or open HTTP `Range: bytes=start-end` header against `totalSize`. */
export function parseByteRange(rangeHeader: string | undefined, totalSize: number): ByteRange | null {
  if (!rangeHeader || totalSize <= 0) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!match) return null
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) return null
  if (!rawStart) {
    const suffix = Number(rawEnd)
    if (!Number.isInteger(suffix) || suffix <= 0) return null
    const start = Math.max(0, totalSize - suffix)
    return { start, end: totalSize - 1 }
  }
  const start = Number(rawStart)
  const end = rawEnd ? Number(rawEnd) : totalSize - 1
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null
  if (start < 0 || start >= totalSize || end < start) return null
  return { start, end: Math.min(end, totalSize - 1) }
}

/** Classify cacheable read-only API paths for persistent offline fallback. */
export function classifyUserApiCache(relApiPath: string): 'immutable' | 'dynamic' | null {
  const clean = relApiPath.replace(/\/+$/, '')
  if (
    clean === 'auth/me'
    || clean === 'billing/status'
    || clean === 'books'
    || clean === 'reading-stats/summary'
    || clean === 'reading-stats/month'
    || clean === 'agent-tools/books'
  ) {
    return 'dynamic'
  }
  if (/^books\/[^/]+\/(?:file|cover|doc\/assets\/[^/]+)$/.test(clean)) {
    return 'immutable'
  }
  if (/^books\/[^/]+\/(?:doc|annotations|notes|bookmark|state|progress|mindmaps|atlas|slides|podcast|podcasts)$/.test(clean)) {
    return 'dynamic'
  }
  if (/^agent-tools\/books\/[^/]+\/(?:outline|passage)$/.test(clean)) {
    return 'dynamic'
  }
  return null
}

/** Return book-related prefixes to invalidate when a mutating API call succeeds. */
export function bookInvalidationPrefixes(relApiPath: string): { exactKeys: string[]; clearBookId: string | null } {
  const clean = relApiPath.replace(/\/+$/, '')
  if (clean === 'books') return { exactKeys: ['books', 'agent-tools/books'], clearBookId: null }
  const m = /^books\/([^/]+)(?:\/(.*))?$/.exec(clean)
  if (!m) return { exactKeys: [], clearBookId: null }
  const bookId = m[1]!
  const rest = m[2] ?? ''
  if (!rest) return { exactKeys: ['books', 'agent-tools/books'], clearBookId: bookId }
  if (rest === 'cover') return { exactKeys: [`books/${bookId}/cover`, 'books'], clearBookId: null }
  if (rest.startsWith('annotations') || rest.startsWith('notes')) {
    return { exactKeys: [`books/${bookId}/annotations`, `books/${bookId}/notes`], clearBookId: null }
  }
  if (rest === 'progress' || rest === 'state' || rest === 'bookmark') {
    return { exactKeys: [`books/${bookId}/${rest}`, 'books'], clearBookId: null }
  }
  if (rest.startsWith('mindmaps') || rest.startsWith('atlas') || rest.startsWith('slides') || rest.startsWith('podcast')) {
    return { exactKeys: [`books/${bookId}/${rest.split('/')[0]}`], clearBookId: null }
  }
  return { exactKeys: [`books/${bookId}/${rest}`, 'books'], clearBookId: null }
}

/**
 * Bounded, atomic, owner-isolated disk cache stored under `<DSH_HOME>/cache/infinite-reader/`.
 * Every filename is SHA-256 hashed so untrusted URL characters never touch filesystem paths.
 * Survives DSH Desktop random-port restarts because persistence lives on the Node Host, not IndexedDB.
 */
export class PersistentDiskCache {
  readonly rootDir: string
  readonly enabled: boolean
  readonly maxBytes: number
  readonly maxEntryBytes: number
  private readonly revalidating = new Map<string, number>()
  private pruning: Promise<void> | null = null

  constructor(options: DiskCacheOptions) {
    this.rootDir = options.rootDir
    this.enabled = options.enabled ?? true
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES
  }

  private originDir(origin: string): string {
    return path.join(this.rootDir, 'origins', sha256(origin))
  }

  private shellPaths(origin: string): { meta: string; body: string } {
    const dir = path.join(this.originDir(origin), 'shell')
    return { meta: path.join(dir, 'shelf.json'), body: path.join(dir, 'shelf.body') }
  }

  private assetPaths(origin: string, key: string): { meta: string; body: string } {
    const hash = sha256(key)
    const dir = path.join(this.originDir(origin), 'assets', hash.slice(0, 2))
    return { meta: path.join(dir, `${hash}.json`), body: path.join(dir, `${hash}.body`) }
  }

  private userEntryPaths(origin: string, userId: string, key: string): { meta: string; body: string } {
    const hash = sha256(key)
    const dir = path.join(this.originDir(origin), 'users', sha256(userId), 'entries', hash.slice(0, 2))
    return { meta: path.join(dir, `${hash}.json`), body: path.join(dir, `${hash}.body`) }
  }

  private async userManifestPath(origin: string, userId: string): Promise<string> {
    const dir = path.join(this.originDir(origin), 'users', sha256(userId))
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    return path.join(dir, 'keys.json')
  }

  shouldRevalidate(key: string, minIntervalMs = 10 * 60_000): boolean {
    const now = Date.now()
    const prev = this.revalidating.get(key) ?? 0
    if (now - prev < minIntervalMs) return false
    this.revalidating.set(key, now)
    return true
  }

  async readShell(origin: string): Promise<CachedEntry | null> {
    if (!this.enabled) return null
    return this.readPair(this.shellPaths(origin))
  }

  async writeShell(origin: string, html: string): Promise<void> {
    if (!this.enabled) return
    const body = Buffer.from(html, 'utf8')
    await this.writePair(this.shellPaths(origin), {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      size: body.byteLength,
      storedAt: Date.now(),
      lastAccessAt: Date.now(),
    }, body)
  }

  async readAsset(origin: string, key: string): Promise<CachedEntry | null> {
    if (!this.enabled) return null
    return this.readPair(this.assetPaths(origin, key))
  }

  async writeAsset(origin: string, key: string, meta: Omit<CacheEntryMeta, 'storedAt' | 'lastAccessAt' | 'size'>, body: Buffer): Promise<void> {
    if (!this.enabled || body.byteLength > this.maxEntryBytes) return
    const now = Date.now()
    await this.writePair(this.assetPaths(origin, key), {
      ...meta,
      size: body.byteLength,
      storedAt: now,
      lastAccessAt: now,
    }, body)
    this.schedulePrune()
  }

  async readUserApi(origin: string, userId: string, key: string): Promise<CachedEntry | null> {
    if (!this.enabled) return null
    return this.readPair(this.userEntryPaths(origin, userId, key))
  }

  async writeUserApi(
    origin: string,
    userId: string,
    key: string,
    meta: Omit<CacheEntryMeta, 'storedAt' | 'lastAccessAt' | 'size'>,
    body: Buffer,
  ): Promise<void> {
    if (!this.enabled || body.byteLength > this.maxEntryBytes) return
    const now = Date.now()
    await this.writePair(this.userEntryPaths(origin, userId, key), {
      ...meta,
      size: body.byteLength,
      storedAt: now,
      lastAccessAt: now,
    }, body)
    await this.recordUserKey(origin, userId, key).catch(() => undefined)
    this.schedulePrune()
  }

  async deleteUserApi(origin: string, userId: string, key: string): Promise<void> {
    const p = this.userEntryPaths(origin, userId, key)
    await Promise.all([
      fs.rm(p.meta, { force: true }),
      fs.rm(p.body, { force: true }),
    ])
  }

  async invalidateUserMutation(origin: string, userId: string, relApiPath: string): Promise<void> {
    if (!this.enabled) return
    const { exactKeys, clearBookId } = bookInvalidationPrefixes(relApiPath)
    for (const k of exactKeys) {
      await this.deleteUserApi(origin, userId, k)
    }
    if (!clearBookId) return
    const manifestPath = await this.userManifestPath(origin, userId)
    let keys: string[] = []
    try {
      keys = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as string[]
    } catch {
      return
    }
    const needle = `books/${clearBookId}`
    const remaining: string[] = []
    for (const k of keys) {
      if (k === needle || k.startsWith(`${needle}/`) || k.startsWith(`${needle}?`)) {
        await this.deleteUserApi(origin, userId, k)
      } else {
        remaining.push(k)
      }
    }
    await this.atomicWrite(manifestPath, Buffer.from(JSON.stringify(remaining), 'utf8'))
  }

  async stats(): Promise<CacheStats> {
    if (!this.enabled) {
      return { enabled: false, totalBytes: 0, assetBytes: 0, userBytes: 0, shellBytes: 0, entryCount: 0, maxBytes: this.maxBytes }
    }
    let assetBytes = 0
    let userBytes = 0
    let shellBytes = 0
    let entryCount = 0
    for (const file of await this.walkFiles(this.rootDir)) {
      if (!file.endsWith('.body')) continue
      try {
        const st = await fs.stat(file)
        entryCount += 1
        if (file.includes(`${path.sep}assets${path.sep}`)) assetBytes += st.size
        else if (file.includes(`${path.sep}users${path.sep}`)) userBytes += st.size
        else shellBytes += st.size
      } catch {
        /* ignore concurrent deletion */
      }
    }
    return {
      enabled: true,
      totalBytes: assetBytes + userBytes + shellBytes,
      assetBytes,
      userBytes,
      shellBytes,
      entryCount,
      maxBytes: this.maxBytes,
    }
  }

  async clear(): Promise<CacheStats> {
    this.revalidating.clear()
    await fs.rm(this.rootDir, { recursive: true, force: true })
    return this.stats()
  }

  private async recordUserKey(origin: string, userId: string, key: string): Promise<void> {
    const manifestPath = await this.userManifestPath(origin, userId)
    let keys: string[] = []
    try {
      const parsed = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
      if (Array.isArray(parsed)) keys = parsed.filter((x): x is string => typeof x === 'string')
    } catch {
      keys = []
    }
    if (keys.includes(key)) return
    keys.push(key)
    await this.atomicWrite(manifestPath, Buffer.from(JSON.stringify(keys), 'utf8'))
  }

  private async readPair(paths: { meta: string; body: string }): Promise<CachedEntry | null> {
    try {
      const [metaRaw, bodyStat] = await Promise.all([
        fs.readFile(paths.meta, 'utf8'),
        fs.stat(paths.body),
      ])
      const meta = JSON.parse(metaRaw) as CacheEntryMeta
      if (!meta || typeof meta.status !== 'number' || !meta.headers || !bodyStat.isFile()) return null
      if (bodyStat.size !== meta.size) return null
      // Best-effort LRU access stamp update (throttled to avoid thrashing disk on every read).
      if (Date.now() - meta.lastAccessAt > 60_000) {
        const updated: CacheEntryMeta = { ...meta, lastAccessAt: Date.now() }
        void this.atomicWrite(paths.meta, Buffer.from(JSON.stringify(updated), 'utf8')).catch(() => undefined)
      }
      return { meta, bodyPath: paths.body }
    } catch {
      return null
    }
  }

  private async writePair(paths: { meta: string; body: string }, meta: CacheEntryMeta, body: Buffer): Promise<void> {
    await fs.mkdir(path.dirname(paths.meta), { recursive: true, mode: 0o700 })
    await this.atomicWrite(paths.body, body)
    await this.atomicWrite(paths.meta, Buffer.from(JSON.stringify(meta), 'utf8'))
  }

  private async atomicWrite(target: string, data: Buffer): Promise<void> {
    const tmp = `${target}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    await fs.writeFile(tmp, data, { mode: 0o600 })
    await fs.rename(tmp, target)
  }

  private schedulePrune(): void {
    if (this.pruning) return
    this.pruning = this.pruneIfNeeded()
      .catch(() => undefined)
      .finally(() => { this.pruning = null })
  }

  private async pruneIfNeeded(): Promise<void> {
    const files = await this.walkFiles(this.rootDir)
    const entries: Array<{ body: string; meta: string; size: number; lastAccessAt: number }> = []
    let total = 0
    for (const file of files) {
      if (!file.endsWith('.body')) continue
      // Never evict the SPA HTML shell itself.
      if (file.endsWith(`${path.sep}shelf.body`)) continue
      const metaPath = file.slice(0, -'.body'.length) + '.json'
      try {
        const [st, metaRaw] = await Promise.all([fs.stat(file), fs.readFile(metaPath, 'utf8')])
        const meta = JSON.parse(metaRaw) as CacheEntryMeta
        total += st.size
        entries.push({ body: file, meta: metaPath, size: st.size, lastAccessAt: meta.lastAccessAt || meta.storedAt || 0 })
      } catch {
        /* ignore incomplete/concurrent entry */
      }
    }
    if (total <= this.maxBytes) return
    const target = Math.floor(this.maxBytes * 0.85)
    entries.sort((a, b) => a.lastAccessAt - b.lastAccessAt)
    for (const e of entries) {
      if (total <= target) break
      await Promise.all([
        fs.rm(e.body, { force: true }),
        fs.rm(e.meta, { force: true }),
      ])
      total -= e.size
    }
  }

  private async walkFiles(dir: string): Promise<string[]> {
    let items
    try {
      items = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const out: string[] = []
    for (const item of items) {
      const full = path.join(dir, item.name)
      if (item.isDirectory()) out.push(...await this.walkFiles(full))
      else if (item.isFile()) out.push(full)
    }
    return out
  }
}
