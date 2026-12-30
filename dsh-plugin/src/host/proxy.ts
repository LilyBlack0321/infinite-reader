import { createReadStream } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { PROXY_PREFIX } from '../types.ts'
import { InfiniteReaderApiError, type InfiniteReaderClient } from './client.ts'
import {
  classifyUserApiCache,
  isImmutableAssetKey,
  parseByteRange,
  type CachedEntry,
  type PersistentDiskCache,
} from './diskCache.ts'
import { HandoverUnavailableError, type SessionHandoverManager } from './sessionHandover.ts'
import { matchLocalAiRoute, matchLocalCanvasRunRoute, matchLocalTranslateRoute, type LocalAiRunner } from './localAi.ts'
import { getCurrentPluginVersion, type PluginUpdateChecker } from './updateCheck.ts'

const MAX_CONTROL_BODY_BYTES = 16 * 1024
const MAX_LOCAL_AI_BODY_BYTES = 128 * 1024
const SSE_KEEPALIVE_MS = 25_000
const ASSET_ROOTS = ['assets/', 'atlas/', 'dict/', 'pdfjs/', 'excalidraw-assets/', 'fonts/', 'samples/', 'pwa/'] as const
const EXACT_ASSETS = new Set(['favicon.svg', 'manifest.webmanifest'])
const FORWARD_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'range',
  'if-none-match',
  'if-modified-since',
  'x-filename',
  'last-event-id',
] as const
const BLOCKED_RESPONSE_HEADERS = new Set([
  'set-cookie',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
])

/** Reject traversal segments, backslashes, control chars, and encoded slashes before forwarding upstream. */
export function isSafeSubpath(rawPath: string): boolean {
  if (!rawPath || rawPath.startsWith('//') || rawPath.includes('\\')) return false
  if (/[\u0000-\u001f\u007f]/.test(rawPath)) return false
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return false
  }
  if (decoded.includes('\\') || /[\u0000-\u001f\u007f]/.test(decoded)) return false
  const segments = decoded.split('/')
  if (segments.some((s) => s === '..' || s === '.')) return false
  return true
}

export function resolveAssetTarget(subpath: string): string | null {
  if (!subpath.startsWith('/assets/')) return null
  const rel = subpath.slice('/assets/'.length)
  if (!isSafeSubpath(rel)) return null
  if (EXACT_ASSETS.has(rel)) return `/${rel}`
  if (!ASSET_ROOTS.some((prefix) => rel.startsWith(prefix))) return null
  return `/${rel}`
}

/**
 * Rewrite root-relative asset tags in the fetched SPA HTML shell and inject
 * `window.__IR_APP_CONFIG__` so the full 3D Infinite Reader runs same-origin inside DSH
 * with Bearer auth injected exclusively by the Host proxy.
 */
export function rewriteAppShellHtml(
  html: string,
  prefix = PROXY_PREFIX,
  options?: { askHandover?: boolean; localAi?: boolean },
): string {
  const cfg = JSON.stringify({
    appBase: `${prefix}/app`,
    apiBase: `${prefix}/api`,
    assetBase: `${prefix}/assets`,
    embed: 'dsh-same-origin',
    ...(options?.askHandover ? { askHandover: true } : {}),
    ...(options?.localAi ? { localAi: true } : {}),
  }).replace(/</g, '\\u003c')
  const script = `<script>window.__IR_APP_CONFIG__=${cfg};</script>`
  let out = html.replace(/<link\b[^>]*rel\s*=\s*["']manifest["'][^>]*>\s*/gi, '')
  out = out.replace(
    /((?:href|src)\s*=\s*["'])\/(assets|pwa|atlas|dict|pdfjs|excalidraw-assets|fonts|samples)\//gi,
    `$1${prefix}/assets/$2/`,
  )
  out = out.replace(
    /((?:href|src)\s*=\s*["'])\/(favicon\.svg)(["'])/gi,
    `$1${prefix}/assets/$2$3`,
  )
  if (/<head[^>]*>/i.test(out)) {
    return out.replace(/<head([^>]*)>/i, `<head$1>${script}`)
  }
  return `${script}${out}`
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

function sendError(res: ServerResponse, err: unknown): void {
  if (err instanceof InfiniteReaderApiError) {
    sendJson(res, err.status, {
      error: {
        code: err.code,
        message: err.message,
        ...(err.retryAfter !== undefined ? { retryAfter: err.retryAfter } : {}),
      },
    })
    return
  }
  if (err instanceof HandoverUnavailableError) {
    sendJson(res, 501, { error: { code: err.code, message: err.message } })
    return
  }
  if (err instanceof HarnessError) {
    const status = err.code === 'INVALID_REQUEST' ? 400 : err.code === 'BEARER_UNSUPPORTED' ? 501 : 502
    sendJson(res, status, { error: { code: err.code, message: err.message } })
    return
  }
  sendJson(res, 502, {
    error: { code: 'IR_PROXY_ERROR', message: err instanceof Error ? err.message : 'Upstream proxy error' },
  })
}

async function readJsonBody(req: IncomingMessage, maxBytes = MAX_CONTROL_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBytes) {
      throw new HarnessError('Request body too large.', 'INVALID_REQUEST')
    }
    chunks.push(buf)
  }
  if (chunks.length === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HarnessError('Request body must be valid JSON.', 'INVALID_REQUEST')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HarnessError('Request body must be a JSON object.', 'INVALID_REQUEST')
  }
  return parsed as Record<string, unknown>
}

const SHELL_TIMEOUT_MS = 3500
const AUTH_ME_TIMEOUT_MS = 4000
const DYNAMIC_API_TIMEOUT_MS = 8000
const RETRYABLE_UPSTREAM_STATUSES = new Set([502, 503, 504])

function combineTimeout(signal: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
}

function collectResponseHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (!BLOCKED_RESPONSE_HEADERS.has(lower)) out[lower] = value
  })
  return out
}

async function readUpstreamBufferCapped(
  upstream: Response,
  maxBytes: number,
): Promise<{ full: Buffer } | { stream: Readable }> {
  const declared = Number(upstream.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    if (!upstream.body) return { full: Buffer.alloc(0) }
    return { stream: Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]) }
  }
  if (!upstream.body) return { full: Buffer.alloc(0) }
  const reader = upstream.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const buf = Buffer.from(value)
    total += buf.byteLength
    if (total > maxBytes) {
      const rest = Readable.from(
        (async function* () {
          for (const c of chunks) yield c
          yield buf
          while (true) {
            const nxt = await reader.read()
            if (nxt.done) break
            yield Buffer.from(nxt.value)
          }
        })(),
      )
      return { stream: rest }
    }
    chunks.push(buf)
  }
  return { full: Buffer.concat(chunks) }
}

async function serveCachedEntry(
  req: IncomingMessage,
  res: ServerResponse,
  entry: CachedEntry,
  method: string,
  cacheTag: 'hit' | 'hit-stale' | 'stale-offline',
): Promise<number> {
  const ifNoneMatch = typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : undefined
  if (ifNoneMatch && entry.meta.etag && ifNoneMatch === entry.meta.etag) {
    res.writeHead(304, {
      etag: entry.meta.etag,
      'x-content-type-options': 'nosniff',
      'x-ir-cache': cacheTag,
    })
    res.end()
    return 304
  }

  const outHeaders: Record<string, string> = {
    ...entry.meta.headers,
    'x-content-type-options': 'nosniff',
    'x-ir-cache': cacheTag,
    'accept-ranges': 'bytes',
  }
  if (cacheTag === 'stale-offline') {
    outHeaders['cache-control'] = 'no-store'
  } else if (!outHeaders['cache-control']) {
    outHeaders['cache-control'] = 'no-cache'
  }

  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined
  if (rangeHeader && entry.meta.status === 200) {
    const range = parseByteRange(rangeHeader, entry.meta.size)
    if (!range) {
      res.writeHead(416, {
        'content-range': `bytes */${entry.meta.size}`,
        'x-content-type-options': 'nosniff',
        'x-ir-cache': cacheTag,
      })
      res.end()
      return 416
    }
    outHeaders['content-range'] = `bytes ${range.start}-${range.end}/${entry.meta.size}`
    outHeaders['content-length'] = String(range.end - range.start + 1)
    res.writeHead(206, outHeaders)
    if (method === 'HEAD') {
      res.end()
      return 206
    }
    await new Promise<void>((resolve, reject) => {
      const rs = createReadStream(entry.bodyPath, { start: range.start, end: range.end })
      rs.on('error', reject)
      res.on('error', reject)
      res.on('finish', resolve)
      rs.pipe(res)
    })
    return 206
  }

  outHeaders['content-length'] = String(entry.meta.size)
  res.writeHead(entry.meta.status, outHeaders)
  if (method === 'HEAD' || entry.meta.size === 0) {
    res.end()
    return entry.meta.status
  }
  await new Promise<void>((resolve, reject) => {
    const rs = createReadStream(entry.bodyPath)
    rs.on('error', reject)
    res.on('error', reject)
    res.on('finish', resolve)
    rs.pipe(res)
  })
  return entry.meta.status
}

function writeBufferResponse(
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body: Buffer,
  method: string,
  cacheTag: 'miss' | 'bypass',
): void {
  const outHeaders: Record<string, string> = {
    ...headers,
    'x-content-type-options': 'nosniff',
    'x-ir-cache': cacheTag,
    'content-length': String(body.byteLength),
  }
  if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
  res.writeHead(status, outHeaders)
  res.end(method === 'HEAD' ? undefined : body)
}

export function registerWebProxy(
  ctx: Context,
  client: InfiniteReaderClient,
  fetchImpl: typeof fetch = globalThis.fetch,
  cache?: PersistentDiskCache,
  handover?: SessionHandoverManager,
  localAi?: LocalAiRunner,
  updateChecker?: PluginUpdateChecker,
): () => void {
  const closeSseStreams = new Set<() => void>()
  const disposeRoute = ctx.webServer.register({
    kind: 'prefix',
    path: PROXY_PREFIX,
    auth: 'required',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      const abort = new AbortController()
      const onClose = () => {
        if (!res.writableEnded) abort.abort()
      }
      res.once('close', onClose)
      try {
        const parsed = new URL(req.url ?? '/', 'http://dsh.local')
        const pathname = parsed.pathname
        if (!pathname.startsWith(PROXY_PREFIX)) {
          sendJson(res, 404, { error: { code: 'not_found', message: 'Not found' } })
          return
        }
        const subpath = pathname.slice(PROXY_PREFIX.length) || '/'
        const method = (req.method ?? 'GET').toUpperCase()

        // ---- Control endpoints (token never leaves Host) ----
        if (subpath === '/_status' && method === 'GET') {
          sendJson(res, 200, await client.status(abort.signal))
          return
        }
        if (subpath === '/_update' && method === 'GET') {
          const force = parsed.searchParams.get('force') === '1' || parsed.searchParams.get('force') === 'true'
          if (!updateChecker) {
            sendJson(res, 200, {
              currentVersion: getCurrentPluginVersion(),
              latestVersion: null,
              updateAvailable: false,
              downloadUrl: null,
              latestUrl: null,
              sha512: null,
              publishedAt: null,
              commit: null,
              notes: null,
              checkedAt: Date.now(),
              error: 'disabled',
            })
            return
          }
          sendJson(res, 200, await updateChecker.check(force, abort.signal))
          return
        }
        if (subpath === '/_auth/email/request' && method === 'POST') {
          const body = await readJsonBody(req)
          const email = typeof body.email === 'string' ? body.email.trim() : ''
          if (!email) throw new HarnessError('Email is required.', 'INVALID_REQUEST')
          sendJson(res, 200, await client.requestEmailCode(email, abort.signal))
          return
        }
        if (subpath === '/_auth/email/verify' && method === 'POST') {
          const body = await readJsonBody(req)
          const email = typeof body.email === 'string' ? body.email.trim() : ''
          const code = typeof body.code === 'string' ? body.code.trim() : ''
          const termsVersion = typeof body.termsVersion === 'string' ? body.termsVersion.trim() : ''
          const accepted = body.accepted === true
          if (!email || !/^\d{6}$/.test(code) || !termsVersion || !accepted) {
            throw new HarnessError('Valid email, 6-digit code, and terms acceptance are required.', 'INVALID_REQUEST')
          }
          await client.verifyEmailCodeAndSave({ email, code, termsVersion, accepted }, abort.signal)
          sendJson(res, 200, await client.status(abort.signal))
          return
        }
        if (subpath === '/_auth/logout' && method === 'POST') {
          await client.signOut(abort.signal)
          sendJson(res, 200, await client.status(abort.signal))
          return
        }
        if (subpath === '/_cache' && method === 'GET') {
          if (!cache) {
            sendJson(res, 200, { enabled: false, totalBytes: 0, assetBytes: 0, userBytes: 0, shellBytes: 0, entryCount: 0, maxBytes: 0 })
            return
          }
          sendJson(res, 200, await cache.stats())
          return
        }
        if (subpath === '/_cache/clear' && method === 'POST') {
          if (!cache) {
            sendJson(res, 200, { enabled: false, totalBytes: 0, assetBytes: 0, userBytes: 0, shellBytes: 0, entryCount: 0, maxBytes: 0 })
            return
          }
          sendJson(res, 200, await cache.clear())
          return
        }
        if (subpath === '/_events' && method === 'GET') {
          const grant = await client.readGrant()
          if (!grant) {
            sendJson(res, 401, { error: { code: 'unauthorized', message: 'Please sign in to Infinite Reader first.' } })
            return
          }
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-store, must-revalidate',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
            'x-content-type-options': 'nosniff',
          })
          ;(res as ServerResponse & { flushHeaders?: () => void }).flushHeaders?.()
          res.write(': connected\n\n')
          let closed = false
          const streamOrigin = client.config.baseUrl
          const streamUserId = grant.userId
          const unsubscribe = handover?.onChatSynced((event) => {
            if (closed || res.writableEnded) return
            if (event.origin !== streamOrigin || event.userId !== streamUserId) return
            const data = JSON.stringify({ bookId: event.bookId, syncedAt: event.syncedAt })
            res.write(`event: chat-synced\ndata: ${data}\n\n`)
          })
          const pingTimer = setInterval(() => {
            if (closed || res.writableEnded) return
            res.write(': ping\n\n')
          }, SSE_KEEPALIVE_MS)
          if (typeof pingTimer.unref === 'function') pingTimer.unref()
          const cleanup = () => {
            if (closed) return
            closed = true
            clearInterval(pingTimer)
            unsubscribe?.()
            closeSseStreams.delete(cleanup)
            if (!res.writableEnded) res.end()
          }
          closeSseStreams.add(cleanup)
          req.once?.('close', cleanup)
          res.once('close', cleanup)
          return
        }
        if (subpath === '/_sessions' && method === 'GET') {
          const grant = await client.readGrant()
          if (!grant) {
            sendJson(res, 401, { error: { code: 'unauthorized', message: 'Please sign in to Infinite Reader first.' } })
            return
          }
          const sessions = handover
            ? await handover.listSessionsForUser(client.config.baseUrl, grant.userId)
            : {}
          sendJson(res, 200, { sessions })
          return
        }
        if (subpath === '/_handover' && method === 'POST') {
          const grant = await client.readGrant()
          if (!grant) {
            sendJson(res, 401, { error: { code: 'unauthorized', message: 'Please sign in to Infinite Reader first.' } })
            return
          }
          if (!handover) {
            throw new HandoverUnavailableError('Session handover is not configured on this host.')
          }
          const body = await readJsonBody(req)
          const bookId = typeof body.bookId === 'string' ? body.bookId.trim() : ''
          const bookTitle = typeof body.bookTitle === 'string' ? body.bookTitle.trim() : ''
          const author = typeof body.author === 'string' ? body.author.trim() : null
          const workspaceId = typeof body.workspaceId === 'string' && body.workspaceId.trim() ? body.workspaceId.trim() : undefined
          const forceNew = body.forceNew === true
          if (!bookId || !/^[A-Za-z0-9_-]{1,100}$/.test(bookId) || !bookTitle) {
            throw new HarnessError('Valid bookId and bookTitle are required.', 'INVALID_REQUEST')
          }
          sendJson(
            res,
            200,
            await handover.handoverBook(
              grant.userId,
              { bookId, bookTitle: bookTitle.slice(0, 300), author, workspaceId, forceNew },
              abort.signal,
            ),
          )
          return
        }

        // ---- Same-origin embedded full 3D SPA shell (/api/infinite-reader/app/*) ----
        if (subpath === '/app' || subpath.startsWith('/app/')) {
          if (method !== 'GET' && method !== 'HEAD') {
            sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Method not allowed' } })
            return
          }
          const relApp = subpath === '/app' ? '/' : subpath.slice('/app'.length)
          if (!isSafeSubpath(relApp)) {
            sendJson(res, 400, { error: { code: 'invalid_path', message: 'Invalid app path' } })
            return
          }
          try {
            const upstream = await fetchImpl(`${client.config.baseUrl}/shelf`, {
              method: 'GET',
              headers: { accept: 'text/html' },
              redirect: 'error',
              signal: cache?.enabled ? combineTimeout(abort.signal, SHELL_TIMEOUT_MS) : abort.signal,
            })
            if (upstream.ok) {
              const html = rewriteAppShellHtml(await upstream.text(), PROXY_PREFIX, {
                askHandover: Boolean(handover?.isAvailable()),
                localAi: Boolean(localAi?.isEnabled()),
              })
              await cache?.writeShell(client.config.baseUrl, html).catch(() => undefined)
              res.writeHead(200, {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff',
                'x-ir-cache': 'miss',
              })
              res.end(method === 'HEAD' ? undefined : html)
              return
            }
            if (RETRYABLE_UPSTREAM_STATUSES.has(upstream.status)) {
              const cachedShell = await cache?.readShell(client.config.baseUrl)
              if (cachedShell) {
                await serveCachedEntry(req, res, cachedShell, method, 'stale-offline')
                return
              }
            }
            sendJson(res, upstream.status >= 400 ? upstream.status : 502, {
              error: { code: 'IR_APP_SHELL_FAILED', message: `Failed to load Infinite Reader app (${upstream.status})` },
            })
            return
          } catch (err) {
            if (abort.signal.aborted) throw err
            const cachedShell = await cache?.readShell(client.config.baseUrl)
            if (cachedShell) {
              await serveCachedEntry(req, res, cachedShell, method, 'stale-offline')
              return
            }
            throw err
          }
        }

        // ---- Static asset pass-through with persistent disk cache ----
        const assetPath = resolveAssetTarget(subpath)
        if (assetPath) {
          if (method !== 'GET' && method !== 'HEAD') {
            sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Method not allowed' } })
            return
          }
          const assetKey = `${assetPath}${parsed.search}`
          const targetUrl = `${client.config.baseUrl}${assetKey}`
          if (cache?.enabled && method === 'GET') {
            const cachedAsset = await cache.readAsset(client.config.baseUrl, assetKey)
            if (cachedAsset) {
              const isImm = Boolean(cachedAsset.meta.immutable || isImmutableAssetKey(assetPath, cachedAsset.meta.headers['cache-control']))
              await serveCachedEntry(req, res, cachedAsset, method, isImm ? 'hit' : 'hit-stale')
              if (!isImm && cache.shouldRevalidate(`asset:${client.config.baseUrl}:${assetKey}`)) {
                void revalidateAsset(fetchImpl, cache, client.config.baseUrl, assetKey, targetUrl, cachedAsset.meta.etag)
              }
              return
            }
          }
          if (cache?.enabled && method === 'GET' && !req.headers.range) {
            const upstream = await fetchImpl(targetUrl, {
              method: 'GET',
              headers: forwardHeadersFromReq(req, undefined),
              redirect: 'error',
              signal: abort.signal,
            })
            if (upstream.status === 200) {
              const outHeaders = collectResponseHeaders(upstream.headers)
              const read = await readUpstreamBufferCapped(upstream, cache.maxEntryBytes)
              if ('full' in read) {
                const immutable = isImmutableAssetKey(assetPath, outHeaders['cache-control'])
                await cache.writeAsset(client.config.baseUrl, assetKey, {
                  status: 200,
                  headers: outHeaders,
                  ...(outHeaders.etag ? { etag: outHeaders.etag } : {}),
                  immutable,
                }, read.full).catch(() => undefined)
                writeBufferResponse(res, 200, outHeaders, read.full, method, 'miss')
                return
              }
              if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
              outHeaders['x-content-type-options'] = 'nosniff'
              outHeaders['x-ir-cache'] = 'bypass'
              res.writeHead(200, outHeaders)
              await pipeNodeReadable(read.stream, res)
              return
            }
            const outHeaders = collectResponseHeaders(upstream.headers)
            if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
            outHeaders['x-content-type-options'] = 'nosniff'
            res.writeHead(upstream.status, outHeaders)
            if (!upstream.body) { res.end(); return }
            await pipeNodeReadable(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]), res)
            return
          }
          await pipeUpstream(fetchImpl, targetUrl, undefined, req, res, method, abort.signal)
          return
        }

        // ---- Authenticated API reverse proxy (/api/infinite-reader/api/* -> baseUrl/api/*) ----
        if (subpath.startsWith('/api/')) {
          const relApi = subpath.slice('/api/'.length)
          if (!isSafeSubpath(relApi)) {
            sendJson(res, 400, { error: { code: 'invalid_path', message: 'Invalid API path' } })
            return
          }
          const grant = await client.readGrant()
          if (!grant) {
            sendJson(res, 401, { error: { code: 'IR_NOT_CONNECTED', message: 'Sign in to Infinite Reader first.' } })
            return
          }
          const targetUrl = `${client.config.baseUrl}/api/${relApi}${parsed.search}`
          const apiKey = `${relApi}${parsed.search}`
          const canvasRun = method === 'POST' && localAi?.isEnabled() ? matchLocalCanvasRunRoute(relApi) : null
          if (canvasRun && localAi) {
            const rawBody = await readJsonBody(req, MAX_LOCAL_AI_BODY_BYTES)
            const selection = await localAi.resolveModel(abort.signal)
            if (selection) {
              res.writeHead(200, {
                'content-type': 'text/event-stream; charset=utf-8',
                'cache-control': 'no-store, no-transform',
                'x-content-type-options': 'nosniff',
                'x-ir-llm': 'dsh',
              })
              const keepalive = setInterval(() => {
                if (!res.writableEnded) res.write(': keepalive\n\n')
              }, SSE_KEEPALIVE_MS)
              keepalive.unref?.()
              try {
                await localAi.streamCanvasRun({
                  bookId: canvasRun.bookId,
                  itemId: canvasRun.itemId,
                  body: rawBody,
                  selection,
                  emit: (event, data) => {
                    if (!res.writableEnded) {
                      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
                    }
                  },
                  signal: abort.signal,
                })
              } finally {
                clearInterval(keepalive)
                if (!res.writableEnded) res.end()
              }
              return
            }
            // No DSH model configured: fall through to Cloudflare upstream with the parsed body.
            const fallbackRes = await fetchImpl(targetUrl, {
              method: 'POST',
              headers: forwardHeadersFromReq(req, grant.token),
              body: JSON.stringify(rawBody),
              redirect: 'error',
              signal: abort.signal,
            })
            if (fallbackRes.status === 401) {
              await client.revokeGrantIfMatching(grant.token)
            }
            const outHeaders = collectResponseHeaders(fallbackRes.headers)
            outHeaders['x-content-type-options'] = 'nosniff'
            if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
            res.writeHead(fallbackRes.status, outHeaders)
            if (!fallbackRes.body) { res.end(); return }
            await pipeNodeReadable(Readable.fromWeb(fallbackRes.body as Parameters<typeof Readable.fromWeb>[0]), res)
            return
          }
          if (method === 'POST' && localAi?.isEnabled() && (matchLocalAiRoute(relApi) || matchLocalTranslateRoute(relApi))) {
            const rawBody = await readJsonBody(req, MAX_LOCAL_AI_BODY_BYTES)
            const handled = await localAi.handlePost(relApi, rawBody, abort.signal)
            if (handled.handled) {
              const out = JSON.stringify(handled.payload)
              res.writeHead(handled.status, {
                'content-type': 'application/json; charset=utf-8',
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff',
                'x-ir-llm': 'dsh',
              })
              res.end(out)
              return
            }
            // If no DSH model is available, fall through to Cloudflare using the parsed body.
            const fallbackRes = await fetchImpl(targetUrl, {
              method: 'POST',
              headers: forwardHeadersFromReq(req, grant.token),
              body: JSON.stringify(rawBody),
              redirect: 'error',
              signal: abort.signal,
            })
            if (fallbackRes.status === 401) {
              await client.revokeGrantIfMatching(grant.token)
            }
            const outHeaders = collectResponseHeaders(fallbackRes.headers)
            outHeaders['x-content-type-options'] = 'nosniff'
            if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
            res.writeHead(fallbackRes.status, outHeaders)
            if (!fallbackRes.body) { res.end(); return }
            await pipeNodeReadable(Readable.fromWeb(fallbackRes.body as Parameters<typeof Readable.fromWeb>[0]), res)
            return
          }
          const cacheKind = cache?.enabled && (method === 'GET' || method === 'HEAD') ? classifyUserApiCache(relApi) : null

          if (cache && cacheKind === 'immutable') {
            const cached = await cache.readUserApi(client.config.baseUrl, grant.userId, apiKey)
            if (cached) {
              await serveCachedEntry(req, res, cached, method, 'hit')
              return
            }
            if (method === 'GET' && !req.headers.range) {
              const upstream = await fetchImpl(targetUrl, {
                method: 'GET',
                headers: forwardHeadersFromReq(req, grant.token),
                redirect: 'error',
                signal: abort.signal,
              })
              if (upstream.status === 401) {
                await client.revokeGrantIfMatching(grant.token)
              }
              if (upstream.status === 200) {
                const outHeaders = collectResponseHeaders(upstream.headers)
                const read = await readUpstreamBufferCapped(upstream, cache.maxEntryBytes)
                if ('full' in read) {
                  await cache.writeUserApi(client.config.baseUrl, grant.userId, apiKey, {
                    status: 200,
                    headers: outHeaders,
                    ...(outHeaders.etag ? { etag: outHeaders.etag } : {}),
                    immutable: true,
                  }, read.full).catch(() => undefined)
                  writeBufferResponse(res, 200, outHeaders, read.full, method, 'miss')
                  return
                }
                if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
                outHeaders['x-content-type-options'] = 'nosniff'
                outHeaders['x-ir-cache'] = 'bypass'
                res.writeHead(200, outHeaders)
                await pipeNodeReadable(read.stream, res)
                return
              }
              const outHeaders = collectResponseHeaders(upstream.headers)
              if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
              outHeaders['x-content-type-options'] = 'nosniff'
              res.writeHead(upstream.status, outHeaders)
              if (!upstream.body) { res.end(); return }
              await pipeNodeReadable(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]), res)
              return
            }
          }

          if (cache && cacheKind === 'dynamic') {
            const timeoutMs = relApi.replace(/\/+$/, '') === 'auth/me' ? AUTH_ME_TIMEOUT_MS : DYNAMIC_API_TIMEOUT_MS
            try {
              const upstream = await fetchImpl(targetUrl, {
                method,
                headers: forwardHeadersFromReq(req, grant.token),
                redirect: 'error',
                signal: combineTimeout(abort.signal, timeoutMs),
              })
              if (upstream.status === 401) {
                await client.revokeGrantIfMatching(grant.token)
                // Never serve cached user data when the server explicitly rejects the session.
                const outHeaders = collectResponseHeaders(upstream.headers)
                if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
                outHeaders['x-content-type-options'] = 'nosniff'
                res.writeHead(401, outHeaders)
                if (!upstream.body || method === 'HEAD') { res.end(); return }
                await pipeNodeReadable(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]), res)
                return
              }
              if (RETRYABLE_UPSTREAM_STATUSES.has(upstream.status)) {
                const cached = await cache.readUserApi(client.config.baseUrl, grant.userId, apiKey)
                if (cached) {
                  await serveCachedEntry(req, res, cached, method, 'stale-offline')
                  return
                }
              }
              const outHeaders = collectResponseHeaders(upstream.headers)
              if (upstream.status === 200 && method === 'GET' && !req.headers.range) {
                const read = await readUpstreamBufferCapped(upstream, cache.maxEntryBytes)
                if ('full' in read) {
                  await cache.writeUserApi(client.config.baseUrl, grant.userId, apiKey, {
                    status: 200,
                    headers: outHeaders,
                    ...(outHeaders.etag ? { etag: outHeaders.etag } : {}),
                  }, read.full).catch(() => undefined)
                  writeBufferResponse(res, 200, outHeaders, read.full, method, 'miss')
                  return
                }
                if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
                outHeaders['x-content-type-options'] = 'nosniff'
                outHeaders['x-ir-cache'] = 'bypass'
                res.writeHead(200, outHeaders)
                await pipeNodeReadable(read.stream, res)
                return
              }
              if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
              outHeaders['x-content-type-options'] = 'nosniff'
              res.writeHead(upstream.status, outHeaders)
              if (!upstream.body || method === 'HEAD') { res.end(); return }
              await pipeNodeReadable(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]), res)
              return
            } catch (err) {
              if (abort.signal.aborted) throw err
              const cached = await cache.readUserApi(client.config.baseUrl, grant.userId, apiKey)
              if (cached) {
                await serveCachedEntry(req, res, cached, method, 'stale-offline')
                return
              }
              throw err
            }
          }

          const status = await pipeUpstream(
            fetchImpl,
            targetUrl,
            grant.token,
            req,
            res,
            method,
            abort.signal,
          )
          if (status === 401) {
            await client.revokeGrantIfMatching(grant.token)
          } else if (cache && status >= 200 && status < 300 && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
            await cache.invalidateUserMutation(client.config.baseUrl, grant.userId, relApi).catch(() => undefined)
          }
          return
        }

        sendJson(res, 404, { error: { code: 'not_found', message: 'Not found' } })
      } catch (err) {
        if (abort.signal.aborted && res.headersSent) return
        if (!res.headersSent) sendError(res, err)
        else res.destroy()
      } finally {
        res.removeListener('close', onClose)
      }
    },
  })
  return () => {
    for (const close of [...closeSseStreams]) close()
    disposeRoute()
  }
}

function forwardHeadersFromReq(req: IncomingMessage, bearerToken: string | undefined): Headers {
  const headers = new Headers()
  for (const name of FORWARD_REQUEST_HEADERS) {
    const val = req.headers[name]
    if (typeof val === 'string') headers.set(name, val)
    else if (Array.isArray(val) && val.length > 0) headers.set(name, val.join(', '))
  }
  if (bearerToken) headers.set('authorization', `Bearer ${bearerToken}`)
  return headers
}

async function pipeNodeReadable(readable: Readable, res: ServerResponse): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    readable.on('error', reject)
    res.on('error', reject)
    res.on('finish', resolve)
    readable.pipe(res)
  })
}

async function revalidateAsset(
  fetchImpl: typeof fetch,
  cache: PersistentDiskCache,
  origin: string,
  assetKey: string,
  targetUrl: string,
  etag?: string,
): Promise<void> {
  try {
    const headers: Record<string, string> = {}
    if (etag) headers['if-none-match'] = etag
    const upstream = await fetchImpl(targetUrl, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (upstream.status !== 200) return
    const outHeaders = collectResponseHeaders(upstream.headers)
    const read = await readUpstreamBufferCapped(upstream, cache.maxEntryBytes)
    if ('full' in read) {
      await cache.writeAsset(origin, assetKey, {
        status: 200,
        headers: outHeaders,
        ...(outHeaders.etag ? { etag: outHeaders.etag } : {}),
        immutable: isImmutableAssetKey(assetKey, outHeaders['cache-control']),
      }, read.full)
    }
  } catch {
    /* keep existing cached asset on background revalidation failure */
  }
}

async function pipeUpstream(
  fetchImpl: typeof fetch,
  targetUrl: string,
  bearerToken: string | undefined,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  signal: AbortSignal,
): Promise<number> {
  const headers = forwardHeadersFromReq(req, bearerToken)

  const hasBody = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS'
  const upstream = await fetchImpl(targetUrl, {
    method,
    headers,
    redirect: 'error',
    signal,
    ...(hasBody
      ? {
          body: Readable.toWeb(req) as RequestInit['body'],
          duplex: 'half',
        }
      : {}),
  } as RequestInit)

  const outHeaders = collectResponseHeaders(upstream.headers)
  outHeaders['x-content-type-options'] = 'nosniff'
  if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
  res.writeHead(upstream.status, outHeaders)
  if (!upstream.body || method === 'HEAD') {
    res.end()
    return upstream.status
  }
  await pipeNodeReadable(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]), res)
  return upstream.status
}
