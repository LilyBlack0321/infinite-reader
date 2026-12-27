import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolveBaseOrigin, resolvePluginConfig } from '../src/host/config.ts'
import { InfiniteReaderClient } from '../src/host/client.ts'
import { isSafeSubpath, registerWebProxy, resolveAssetTarget, rewriteAppShellHtml } from '../src/host/proxy.ts'
import { registerAccountAuthFlow } from '../src/host/authFlow.ts'
import { registerReaderTools } from '../src/host/tools.ts'

function makeMemoryCredentials() {
  const map = new Map<string, unknown>()
  return {
    map,
    async readRecord(key: string) {
      return map.get(key) as never
    },
    async modifyRecord(key: string, fn: (current: unknown) => Promise<unknown>) {
      const next = await fn(map.get(key))
      if (next === undefined) map.delete(key)
      else map.set(key, next)
    },
    async deleteRecord(key: string) {
      map.delete(key)
    },
  }
}

function makeFakeReq(method: string, url: string, body?: string, headers: Record<string, string> = {}): IncomingMessage {
  const emitter = new EventEmitter() as IncomingMessage & AsyncIterable<Buffer>
  emitter.method = method
  emitter.url = url
  emitter.headers = headers
  emitter[Symbol.asyncIterator] = async function* () {
    if (body !== undefined) yield Buffer.from(body, 'utf8')
  }
  return emitter
}

function makeFakeRes() {
  const emitter = new EventEmitter()
  let statusCode = 200
  let headers: Record<string, unknown> = {}
  const chunks: Buffer[] = []
  let ended = false
  const res = Object.assign(emitter, {
    headersSent: false,
    writableEnded: false,
    writeHead(code: number, h: Record<string, unknown>) {
      statusCode = code
      headers = h
      res.headersSent = true
      return res
    },
    write(chunk: Buffer | string) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      return true
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      ended = true
      res.writableEnded = true
      emitter.emit('finish')
      emitter.emit('close')
      return res
    },
    destroy() {
      ended = true
      res.writableEnded = true
      emitter.emit('close')
    },
  }) as unknown as ServerResponse & { headersSent: boolean; writableEnded: boolean }
  return {
    res,
    read: () => ({ statusCode, headers, text: Buffer.concat(chunks).toString('utf8'), ended }),
  }
}

describe('config validation', () => {
  it('accepts https origins and rejects http unless loopback dev is explicitly enabled', () => {
    assert.equal(resolveBaseOrigin('https://ereader.space', false), 'https://ereader.space')
    assert.equal(resolveBaseOrigin('https://ereader.space/', false), 'https://ereader.space')
    assert.throws(() => resolveBaseOrigin('http://ereader.space', false))
    assert.throws(() => resolveBaseOrigin('http://127.0.0.1:8787', false))
    assert.equal(resolveBaseOrigin('http://127.0.0.1:8787', true), 'http://127.0.0.1:8787')
    assert.equal(resolveBaseOrigin('http://localhost:8787', true), 'http://localhost:8787')
    assert.throws(() => resolveBaseOrigin('https://ereader.space/api', false))
    assert.throws(() => resolveBaseOrigin('https://user:pass@example.com', false))
    assert.throws(() => resolvePluginConfig({ baseUrl: 'https://ereader.space', requestTimeoutMs: 500 }))
  })
})

describe('proxy path guards', () => {
  it('blocks traversal, backslashes, encoded dots, and non-allowlisted asset roots', () => {
    assert.equal(isSafeSubpath('agent-tools/books'), true)
    assert.equal(isSafeSubpath('../admin'), false)
    assert.equal(isSafeSubpath('%2e%2e/secret'), false)
    assert.equal(isSafeSubpath('books\\secret'), false)
    assert.equal(isSafeSubpath('//evil.example/api'), false)
    assert.equal(resolveAssetTarget('/assets/atlas/rivers.json'), '/atlas/rivers.json')
    assert.equal(resolveAssetTarget('/assets/pdfjs/pdf.worker.min.mjs'), '/pdfjs/pdf.worker.min.mjs')
    assert.equal(resolveAssetTarget('/assets/assets/main-abc123.js'), '/assets/main-abc123.js')
    assert.equal(resolveAssetTarget('/assets/pwa/favicon-64.png'), '/pwa/favicon-64.png')
    assert.equal(resolveAssetTarget('/assets/favicon.svg'), '/favicon.svg')
    assert.equal(resolveAssetTarget('/assets/api/auth/me'), null)
    assert.equal(resolveAssetTarget('/assets/atlas/../secret.txt'), null)
    assert.equal(resolveAssetTarget('/assets/assets/../secret.txt'), null)
  })

  it('rewrites SPA shell HTML and injects same-origin runtime config', () => {
    const html = '<!doctype html><html><head><link rel="icon" href="/favicon.svg"><link rel="manifest" href="/manifest.webmanifest"><script type="module" src="/assets/main-1.js"></script><link href="/pwa/a.png"></head><body></body></html>'
    const out = rewriteAppShellHtml(html, '/api/infinite-reader')
    assert.ok(out.includes('window.__IR_APP_CONFIG__='))
    assert.ok(out.includes('"apiBase":"/api/infinite-reader/api"'))
    assert.ok(out.includes('"assetBase":"/api/infinite-reader/assets"'))
    assert.ok(out.includes('"appBase":"/api/infinite-reader/app"'))
    assert.ok(out.includes('src="/api/infinite-reader/assets/assets/main-1.js"'))
    assert.ok(out.includes('href="/api/infinite-reader/assets/favicon.svg"'))
    assert.ok(!out.includes('rel="manifest"'))
    assert.ok(out.includes('href="/api/infinite-reader/assets/pwa/a.png"'))
  })
})

describe('InfiniteReaderClient & auth flow', () => {
  const token = 'a'.repeat(43)
  const newerToken = 'b'.repeat(43)

  it('stores grant, injects bearer header, omits token from status, and revokes only matching token on 401', async () => {
    const creds = makeMemoryCredentials()
    const calls: Array<{ url: string; auth: string | null }> = []
    const client = new InfiniteReaderClient({
      config: resolvePluginConfig({ baseUrl: 'https://ereader.space' }),
      credentials: creds as never,
      fetchImpl: async (input, init) => {
        const url = String(input)
        const h = new Headers(init?.headers)
        calls.push({ url, auth: h.get('authorization') })
        if (url.endsWith('/api/auth/providers')) {
          return new Response(JSON.stringify({ email: true, google: true, termsVersion: '2026-12-10' }), {
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.endsWith('/api/auth/email/verify')) {
          return new Response(
            JSON.stringify({
              user: { id: 'u-1', email: 'reader@example.com', name: 'Reader', avatar_url: null },
              token,
              expiresAt: Date.now() + 3600_000,
              tokenType: 'Bearer',
            }),
            { headers: { 'content-type': 'application/json' } },
          )
        }
        if (url.endsWith('/api/auth/me')) {
          return new Response(
            JSON.stringify({ user: { id: 'u-1', email: 'reader@example.com', name: 'Reader', avatar_url: null } }),
            { headers: { 'content-type': 'application/json' } },
          )
        }
        if (url.endsWith('/api/billing/status')) {
          return new Response(
            JSON.stringify({
              mode: 'enforce',
              bypassed: false,
              plan: 'pro',
              canUseAi: true,
              credits: { total: 3200, subscription: 3200, topup: 0, nextExpiryAt: null },
            }),
            { headers: { 'content-type': 'application/json' } },
          )
        }
        if (url.endsWith('/api/fail-401')) {
          return new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Expired' } }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response('{}', { headers: { 'content-type': 'application/json' } })
      },
    })

    await client.verifyEmailCodeAndSave({
      email: 'reader@example.com',
      code: '123456',
      termsVersion: '2026-12-10',
      accepted: true,
    })

    const st = await client.status()
    assert.equal(st.connected, true)
    assert.equal(st.billing?.credits.total, 3200)
    assert.ok(!JSON.stringify(st).includes(token), 'raw bearer token must never appear in status response')

    // Race safety: revoking an older token must not wipe a newer login.
    await client.verifyTokenAndSave(newerToken)
    assert.equal(await client.revokeGrantIfMatching(token), false)
    assert.equal((await client.readGrant())?.token, newerToken)

    // A 401 response for the active token clears it.
    await assert.rejects(() => client.requestJson('/api/fail-401'))
    assert.equal(await client.readGrant(), null)
    assert.ok(calls.some((c) => c.auth === `Bearer ${newerToken}`))
  })

  it('registers the DSH authorization flow and requires terms confirmation', async () => {
    const creds = makeMemoryCredentials()
    let registeredFlow: { run(s: unknown): Promise<void> } | undefined
    const fakeCtx = {
      authorization: {
        registerFlow(flow: { run(s: unknown): Promise<void> }) {
          registeredFlow = flow
          return () => { registeredFlow = undefined }
        },
      },
    }
    const client = new InfiniteReaderClient({
      config: resolvePluginConfig({ baseUrl: 'https://ereader.space' }),
      credentials: creds as never,
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.endsWith('/api/auth/providers')) {
          return new Response(JSON.stringify({ email: true, google: false, termsVersion: '2026-12-10' }))
        }
        if (url.endsWith('/api/auth/email/request')) {
          return new Response(JSON.stringify({ ok: true, expiresInSec: 600 }))
        }
        return new Response(JSON.stringify({
          user: { id: 'u-2', email: 'flow@example.com', name: null, avatar_url: null },
          token,
          expiresAt: Date.now() + 3600_000,
        }))
      },
    })
    registerAccountAuthFlow(fakeCtx as never, client)
    assert.ok(registeredFlow)

    await assert.rejects(() =>
      registeredFlow!.run({
        method: 'email-otp',
        signal: new AbortController().signal,
        notify() {},
        async prompt(p: { kind: string }) {
          return p.kind === 'select' ? 'decline' : 'unused'
        },
      }),
    )

    const answers = ['accept', 'flow@example.com', '654321']
    await registeredFlow!.run({
      method: 'email-otp',
      signal: new AbortController().signal,
      notify() {},
      async prompt() {
        return answers.shift()
      },
    })
    assert.equal((await client.readGrant())?.email, 'flow@example.com')
  })
})

describe('web proxy and DSH tool registration', () => {
  it('proxies authenticated API requests while stripping browser cookies and blocking set-cookie', async () => {
    const token = 'c'.repeat(43)
    const creds = makeMemoryCredentials()
    let registeredRoute: { handler(req: IncomingMessage, res: ServerResponse): Promise<void> } | undefined
    const seen: { headers?: Headers; url?: string } = {}
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.url = String(input)
      seen.headers = new Headers(init?.headers)
      return new Response(JSON.stringify({ totalBooks: 1, books: [] }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': '__Host-ir_session=leak; HttpOnly',
        },
      })
    }
    const client = new InfiniteReaderClient({
      config: resolvePluginConfig({ baseUrl: 'https://ereader.space' }),
      credentials: creds as never,
      fetchImpl,
    })
    await client.saveGrant({
      baseUrl: 'https://ereader.space',
      token,
      userId: 'u-1',
      email: 'proxy@example.com',
      name: null,
      avatarUrl: null,
      expiresAt: Date.now() + 3600_000,
      savedAt: Date.now(),
    })
    const fakeCtx = {
      webServer: {
        register(route: { handler(req: IncomingMessage, res: ServerResponse): Promise<void> }) {
          registeredRoute = route
          return () => {}
        },
      },
    }
    registerWebProxy(fakeCtx as never, client, fetchImpl)
    assert.ok(registeredRoute)

    const { res, read } = makeFakeRes()
    await registeredRoute!.handler(
      makeFakeReq('GET', '/api/infinite-reader/api/agent-tools/books?query=hi', undefined, {
        cookie: 'dsh_session=secret',
        origin: 'http://127.0.0.1:3080',
      }),
      res,
    )
    const out = read()
    assert.equal(out.statusCode, 200)
    assert.equal(seen.url, 'https://ereader.space/api/agent-tools/books?query=hi')
    assert.equal(seen.headers?.get('authorization'), `Bearer ${token}`)
    assert.equal(seen.headers?.get('cookie'), null)
    assert.equal(seen.headers?.get('origin'), null)
    assert.equal(out.headers['set-cookie'], undefined)
  })

  it('registers all 6 reader tools on ctx.tools and unregisters cleanly', () => {
    const tools: Array<{ name: string }> = []
    const fakeCtx = {
      tools: {
        register(def: { name: string }) {
          tools.push(def)
          return () => {
            const idx = tools.indexOf(def)
            if (idx >= 0) tools.splice(idx, 1)
          }
        },
      },
    }
    const client = new InfiniteReaderClient({
      config: resolvePluginConfig({ baseUrl: 'https://ereader.space' }),
      credentials: makeMemoryCredentials() as never,
    })
    const dispose = registerReaderTools(fakeCtx as never, client)
    assert.deepEqual(tools.map((t) => t.name), [
      'infinite_reader_list_books',
      'infinite_reader_get_outline',
      'infinite_reader_read_passage',
      'infinite_reader_search_book',
      'infinite_reader_search_shelf',
      'infinite_reader_get_notes',
    ])
    dispose()
    assert.equal(tools.length, 0)
  })

  it('streams chat-synced SSE events only for the authenticated user and origin, and cleans up on dispose', async () => {
    const token = 'd'.repeat(43)
    const creds = makeMemoryCredentials()
    let registeredRoute: { handler(req: IncomingMessage, res: ServerResponse): Promise<void> } | undefined
    const client = new InfiniteReaderClient({
      config: resolvePluginConfig({ baseUrl: 'https://ereader.space' }),
      credentials: creds as never,
    })
    const fakeCtx = {
      webServer: {
        register(route: { handler(req: IncomingMessage, res: ServerResponse): Promise<void> }) {
          registeredRoute = route
          return () => {}
        },
      },
    }
    let emit: ((ev: { origin: string; userId: string; bookId: string; syncedAt: number }) => void) | undefined
    let unsubscribed = false
    const fakeHandover = {
      onChatSynced(listener: (ev: { origin: string; userId: string; bookId: string; syncedAt: number }) => void) {
        emit = listener
        return () => {
          unsubscribed = true
          emit = undefined
        }
      },
    }
    const dispose = registerWebProxy(fakeCtx as never, client, globalThis.fetch, undefined, fakeHandover as never)

    // Unauthenticated requests are rejected.
    const unauth = makeFakeRes()
    await registeredRoute!.handler(makeFakeReq('GET', '/api/infinite-reader/_events'), unauth.res)
    assert.equal(unauth.read().statusCode, 401)

    await client.saveGrant({
      baseUrl: 'https://ereader.space',
      token,
      userId: 'u-sse',
      email: 'sse@example.com',
      name: null,
      avatarUrl: null,
      expiresAt: Date.now() + 3600_000,
      savedAt: Date.now(),
    })

    const sse = makeFakeRes()
    await registeredRoute!.handler(makeFakeReq('GET', '/api/infinite-reader/_events'), sse.res)
    assert.equal(sse.read().statusCode, 200)
    assert.equal(sse.read().headers['content-type'], 'text/event-stream; charset=utf-8')
    assert.ok(sse.read().text.includes(': connected'))

    // Other users and origins must be filtered out.
    emit?.({ origin: 'https://ereader.space', userId: 'other-user', bookId: 'b-other', syncedAt: 100 })
    emit?.({ origin: 'https://other.example', userId: 'u-sse', bookId: 'b-origin', syncedAt: 101 })
    emit?.({ origin: 'https://ereader.space', userId: 'u-sse', bookId: 'b-mine', syncedAt: 102 })

    const text = sse.read().text
    assert.ok(!text.includes('b-other'))
    assert.ok(!text.includes('b-origin'))
    assert.ok(text.includes('event: chat-synced'))
    assert.ok(text.includes('"bookId":"b-mine"'))
    assert.equal(sse.read().ended, false)

    dispose()
    assert.equal(unsubscribed, true)
    assert.equal(sse.read().ended, true)
  })

  it('exposes /_sessions filtered to the authenticated user and origin', async () => {
    const token = 'e'.repeat(43)
    const creds = makeMemoryCredentials()
    let registeredRoute: { handler(req: IncomingMessage, res: ServerResponse): Promise<void> } | undefined
    const client = new InfiniteReaderClient({
      config: resolvePluginConfig({ baseUrl: 'https://ereader.space' }),
      credentials: creds as never,
    })
    const fakeCtx = {
      webServer: {
        register(route: { handler(req: IncomingMessage, res: ServerResponse): Promise<void> }) {
          registeredRoute = route
          return () => {}
        },
      },
    }
    const fakeHandover = {
      async listSessionsForUser(origin: string, userId: string) {
        assert.equal(origin, 'https://ereader.space')
        assert.equal(userId, 'u-sess')
        return { 'session-1': { bookId: 'book-a', bookTitle: 'Dune' } }
      },
    }
    const dispose = registerWebProxy(fakeCtx as never, client, globalThis.fetch, undefined, fakeHandover as never)

    const unauth = makeFakeRes()
    await registeredRoute!.handler(makeFakeReq('GET', '/api/infinite-reader/_sessions'), unauth.res)
    assert.equal(unauth.read().statusCode, 401)

    await client.saveGrant({
      baseUrl: 'https://ereader.space',
      token,
      userId: 'u-sess',
      email: 'sess@example.com',
      name: null,
      avatarUrl: null,
      expiresAt: Date.now() + 3600_000,
      savedAt: Date.now(),
    })

    const authed = makeFakeRes()
    await registeredRoute!.handler(makeFakeReq('GET', '/api/infinite-reader/_sessions'), authed.res)
    assert.equal(authed.read().statusCode, 200)
    assert.deepEqual(JSON.parse(authed.read().text), {
      sessions: { 'session-1': { bookId: 'book-a', bookTitle: 'Dune' } },
    })
    dispose()
  })
})
