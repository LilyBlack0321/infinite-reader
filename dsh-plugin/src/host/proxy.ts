import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { PROXY_PREFIX } from '../types.ts'
import { InfiniteReaderApiError, type InfiniteReaderClient } from './client.ts'

const MAX_CONTROL_BODY_BYTES = 16 * 1024
const ASSET_ROOTS = ['assets/', 'atlas/', 'pdfjs/', 'fonts/', 'samples/', 'pwa/'] as const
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
export function rewriteAppShellHtml(html: string, prefix = PROXY_PREFIX): string {
  const cfg = JSON.stringify({
    appBase: `${prefix}/app`,
    apiBase: `${prefix}/api`,
    assetBase: `${prefix}/assets`,
    embed: 'dsh-same-origin',
  }).replace(/</g, '\\u003c')
  const script = `<script>window.__IR_APP_CONFIG__=${cfg};</script>`
  let out = html.replace(/<link\b[^>]*rel\s*=\s*["']manifest["'][^>]*>\s*/gi, '')
  out = out.replace(
    /((?:href|src)\s*=\s*["'])\/(assets|pwa|atlas|pdfjs|fonts|samples)\//gi,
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
  if (err instanceof HarnessError) {
    const status = err.code === 'INVALID_REQUEST' ? 400 : err.code === 'BEARER_UNSUPPORTED' ? 501 : 502
    sendJson(res, status, { error: { code: err.code, message: err.message } })
    return
  }
  sendJson(res, 502, {
    error: { code: 'IR_PROXY_ERROR', message: err instanceof Error ? err.message : 'Upstream proxy error' },
  })
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > MAX_CONTROL_BODY_BYTES) {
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

export function registerWebProxy(
  ctx: Context,
  client: InfiniteReaderClient,
  fetchImpl: typeof fetch = globalThis.fetch,
): () => void {
  return ctx.webServer.register({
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
          const upstream = await fetchImpl(`${client.config.baseUrl}/shelf`, {
            method: 'GET',
            headers: { accept: 'text/html' },
            redirect: 'error',
            signal: abort.signal,
          })
          if (!upstream.ok) {
            sendJson(res, upstream.status >= 400 ? upstream.status : 502, {
              error: { code: 'IR_APP_SHELL_FAILED', message: `Failed to load Infinite Reader app (${upstream.status})` },
            })
            return
          }
          const html = rewriteAppShellHtml(await upstream.text(), PROXY_PREFIX)
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          })
          res.end(method === 'HEAD' ? undefined : html)
          return
        }

        // ---- Static asset pass-through (assets/atlas/pdfjs/fonts/samples/pwa, unauthenticated) ----
        const assetPath = resolveAssetTarget(subpath)
        if (assetPath) {
          if (method !== 'GET' && method !== 'HEAD') {
            sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Method not allowed' } })
            return
          }
          await pipeUpstream(fetchImpl, `${client.config.baseUrl}${assetPath}${parsed.search}`, undefined, req, res, method, abort.signal)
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
          const status = await pipeUpstream(
            fetchImpl,
            `${client.config.baseUrl}/api/${relApi}${parsed.search}`,
            grant.token,
            req,
            res,
            method,
            abort.signal,
          )
          if (status === 401) {
            await client.revokeGrantIfMatching(grant.token)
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
  const headers = new Headers()
  for (const name of FORWARD_REQUEST_HEADERS) {
    const val = req.headers[name]
    if (typeof val === 'string') headers.set(name, val)
    else if (Array.isArray(val) && val.length > 0) headers.set(name, val.join(', '))
  }
  if (bearerToken) headers.set('authorization', `Bearer ${bearerToken}`)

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

  const outHeaders: Record<string, string> = {
    'x-content-type-options': 'nosniff',
  }
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (!BLOCKED_RESPONSE_HEADERS.has(lower)) outHeaders[lower] = value
  })
  if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
  res.writeHead(upstream.status, outHeaders)
  if (!upstream.body || method === 'HEAD') {
    res.end()
    return upstream.status
  }
  const readable = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0])
  await new Promise<void>((resolve, reject) => {
    readable.on('error', reject)
    res.on('error', reject)
    res.on('finish', resolve)
    readable.pipe(res)
  })
  return upstream.status
}
