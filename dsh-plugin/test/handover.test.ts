import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId, buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  HandoverUnavailableError,
  SessionHandoverManager,
  buildNativeHandoverSeed,
  extractSyncMessageFromEvent,
  formatBookSessionTitle,
  parseHandoverUserPrompt,
} from '../src/host/sessionHandover.ts'
import { registerWebProxy, rewriteAppShellHtml } from '../src/host/proxy.ts'
import type { InfiniteReaderClient } from '../src/host/client.ts'
import { DEFAULT_BASE_URL, type HandoverCloudMessage } from '../src/types.ts'

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ir-handover-test-'))
  try {
    return await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

function makeFakeReq(method: string, url: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  const req = Readable.from(payload) as unknown as IncomingMessage
  req.method = method
  req.url = url
  req.headers = { host: 'dsh.local', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }
  return req
}

function makeFakeRes() {
  const res = new EventEmitter() as unknown as ServerResponse & {
    statusCode: number
    headers: Record<string, string>
    chunks: Buffer[]
    writableEnded: boolean
    headersSent: boolean
  }
  res.statusCode = 200
  res.headers = {}
  res.chunks = []
  res.writableEnded = false
  res.headersSent = false
  res.writeHead = ((status: number, headers?: Record<string, string>) => {
    res.statusCode = status
    res.headersSent = true
    if (headers) {
      for (const [k, v] of Object.entries(headers)) res.headers[k.toLowerCase()] = String(v)
    }
    return res
  }) as ServerResponse['writeHead']
  res.write = ((chunk: Buffer | string) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    return true
  }) as ServerResponse['write']
  res.end = ((chunk?: Buffer | string) => {
    if (chunk !== undefined && chunk !== null) {
      res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    res.writableEnded = true
    res.emit('finish')
    res.emit('close')
    return res
  }) as ServerResponse['end']
  res.destroy = (() => res) as ServerResponse['destroy']
  return res
}

function makeMockClient(opts: {
  grant?: { userId: string; token: string } | null
  history?: HandoverCloudMessage[]
  historyError?: Error
}) {
  let historyCalls = 0
  const client = {
    config: { baseUrl: DEFAULT_BASE_URL, allowLoopbackHttp: false, requestTimeoutMs: 5000, cacheEnabled: true, maxCacheMb: 128, localAiMode: 'dsh' },
    readGrant: async () => (opts.grant === undefined ? { userId: 'user-1', token: 'tok-1' } : opts.grant),
    requestJson: async (apiPath: string) => {
      if (apiPath.includes('/chat')) {
        historyCalls += 1
        if (opts.historyError) throw opts.historyError
        return { messages: opts.history ?? [] }
      }
      throw new Error(`Unexpected path: ${apiPath}`)
    },
  } as unknown as InfiniteReaderClient
  return { client, getHistoryCalls: () => historyCalls }
}

test('formatBookSessionTitle sanitizes whitespace and clamps length', () => {
  assert.equal(formatBookSessionTitle('  Alice\n in   Wonderland  '), 'Alice in Wonderland')
  const long = formatBookSessionTitle('A'.repeat(120))
  assert.ok(long.length <= 60)
  assert.ok(long.endsWith('…'))
  assert.equal(formatBookSessionTitle('   '), 'Infinite Reader')
})

test('buildNativeHandoverSeed passes strict DSH v4 checkSessionLog validation', () => {
  const messages: HandoverCloudMessage[] = [
    {
      id: 'u1',
      role: 'user',
      content: 'Why did Alice follow the rabbit?',
      selection: { text: 'Down the rabbit-hole\nwent Alice.' },
      createdAt: 1700000001000,
    },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Curiosity drove her forward [1].',
      model: 'deepseek-chat',
      citations: [
        { n: 1, kind: 'book', bookTitle: 'Alice', chapterTitle: 'Chapter 1' },
        { n: 2, kind: 'web', title: 'Ref', url: 'https://example.com/ref' },
      ],
      createdAt: 1700000002000,
    },
    {
      id: 'a-orphan',
      role: 'assistant',
      content: 'Interrupted thought',
      interrupted: true,
      createdAt: 1700000003000,
    },
  ]
  const { seed, importedCount } = buildNativeHandoverSeed(messages, '《Alice》· 伴读', 1700000000000)
  assert.equal(importedCount, 3)
  assert.equal(seed.at(-1)?.type, 'session/title')

  const sid = SessionId('session-test-validation')
  const header = buildSessionHeader(sid, { cwd: '/tmp', isSeeded: false, createdAt: 1700000000000 })
  const checked = checkSessionLog(sid, header, seed as unknown as SessionEvent[], undefined, 'snapshot')
  assert.equal(checked.events.length, seed.length)
  assert.equal(checked.inheritedEventCount, 0)

  const userEvent = checked.events.find((e) => e.type === 'user/message')!
  const userText = (userEvent.data as { content: Array<{ text: string }> }).content[0].text
  assert.match(userText, /^> Down the rabbit-hole\n> went Alice\.\n\nWhy did Alice follow the rabbit\?$/)

  const assistantEvent = checked.events.find((e) => e.type === 'assistant/message')!
  const assistantText = (assistantEvent.data as { message: { content: Array<{ text: string }> } }).message.content[0].text
  assert.match(assistantText, /\[1\] 《Alice》 · Chapter 1/)
  assert.match(assistantText, /\[2\] \[Web: Ref\]\(https:\/\/example\.com\/ref\)/)

  const empty = buildNativeHandoverSeed([], '《Empty》· 伴读', 1700000000000)
  assert.equal(empty.importedCount, 0)
  assert.equal(empty.seed.length, 1)
  checkSessionLog(sid, header, empty.seed as unknown as SessionEvent[], undefined, 'snapshot')
})

test('SessionHandoverManager creates once, reuses per book, recreates when deleted/archived, and survives concurrency', async () => {
  await withTempDir(async (stateDir) => {
    const events: string[] = []
    const stored = new Set<string>()
    const archived = new Set<string>()
    const attached: string[] = []

    const services: Record<string, unknown> = {
      sessionData: {
        create: async (id: string, meta: { cwd: string }, opts: { seed: readonly Record<string, unknown>[] }) => {
          events.push(`create:${id}`)
          assert.ok(meta.cwd)
          assert.ok(opts.seed.length >= 1)
          return {
            flush: async () => {
              events.push(`flush:${id}`)
              stored.add(id)
            },
            close: async () => {
              events.push(`close:${id}`)
            },
          }
        },
      },
      sessionController: {
        resolveAgent: async (id: string) => {
          events.push(`resolve:${id}`)
          if (stored.has(id)) return { agent: { id } }
          return { error: { code: 'session/not-found', message: 'missing' } }
        },
      },
      workspaceRegistry: {
        get archivedSessionIds() {
          return [...archived]
        },
        environments: {
          mainDirectory: () => stateDir,
        },
        list: () => [
          {
            id: 'ws-1',
            defaultEnvironmentId: 'env-1',
            attachSession: async (id: string) => {
              assert.ok(stored.has(id), 'attachSession must run after flush+close')
              events.push(`attach:${id}`)
              attached.push(id)
            },
          },
        ],
      },
    }

    const mockCtx = { get: (name: string) => services[name] } as unknown as Context
    const { client, getHistoryCalls } = makeMockClient({
      history: [
        { id: 'm1', role: 'user', content: 'Hello' },
        { id: 'm2', role: 'assistant', content: 'Hi!' },
      ],
    })
    const mgr = new SessionHandoverManager({ ctx: mockCtx, client, stateDir })

    // Concurrent calls for same book create only one session.
    const [r1, r2] = await Promise.all([
      mgr.handoverBook('user-1', { bookId: 'book-1', bookTitle: 'Dune' }),
      mgr.handoverBook('user-1', { bookId: 'book-1', bookTitle: 'Dune' }),
    ])
    assert.equal(r1.sessionId, r2.sessionId)
    assert.equal(r1.reused, false)
    assert.equal(r1.importedCount, 2)
    assert.equal(getHistoryCalls(), 1)
    assert.equal(attached.length, 1)
    assert.deepEqual(events.slice(0, 5), [
      `create:${r1.sessionId}`,
      `flush:${r1.sessionId}`,
      `close:${r1.sessionId}`,
      `attach:${r1.sessionId}`,
      `resolve:${r1.sessionId}`,
    ])

    // Subsequent call reuses existing session without re-fetching cloud history.
    const r3 = await mgr.handoverBook('user-1', { bookId: 'book-1', bookTitle: 'Dune' })
    assert.equal(r3.sessionId, r1.sessionId)
    assert.equal(r3.reused, true)
    assert.equal(r3.importedCount, 0)
    assert.equal(getHistoryCalls(), 1)

    // Deleting the stored session triggers clean recreation on next handover.
    stored.delete(r1.sessionId)
    const r4 = await mgr.handoverBook('user-1', { bookId: 'book-1', bookTitle: 'Dune' })
    assert.notEqual(r4.sessionId, r1.sessionId)
    assert.equal(r4.reused, false)
    assert.equal(getHistoryCalls(), 2)

    // Archiving the mapped session also triggers clean recreation.
    archived.add(r4.sessionId)
    const r5 = await mgr.handoverBook('user-1', { bookId: 'book-1', bookTitle: 'Dune' })
    assert.notEqual(r5.sessionId, r4.sessionId)
    assert.equal(r5.reused, false)
    assert.equal(getHistoryCalls(), 3)
  })
})

test('SessionHandoverManager degrades gracefully on history failure and rejects when services missing', async () => {
  await withTempDir(async (stateDir) => {
    const { client } = makeMockClient({ historyError: new Error('offline') })
    const unavailableCtx = { get: () => undefined } as unknown as Context
    const unavailable = new SessionHandoverManager({ ctx: unavailableCtx, client, stateDir })
    assert.equal(unavailable.isAvailable(), false)
    await assert.rejects(
      () => unavailable.handoverBook('user-1', { bookId: 'b1', bookTitle: 'Test' }),
      HandoverUnavailableError,
    )

    const services: Record<string, unknown> = {
      sessionData: {
        create: async () => ({ flush: async () => {}, close: async () => {} }),
      },
      sessionController: {
        resolveAgent: async (id: string) => ({ agent: { id } }),
      },
    }
    const okCtx = { get: (name: string) => services[name] } as unknown as Context
    const mgr = new SessionHandoverManager({ ctx: okCtx, client, stateDir })
    const res = await mgr.handoverBook('user-1', { bookId: 'b1', bookTitle: 'Offline Book' })
    assert.equal(res.reused, false)
    assert.equal(res.importedCount, 0)
    assert.equal(res.warning, 'cloud_history_unavailable,workspace_registry_unavailable')
  })
})

test('proxy /_handover enforces auth/validation and rewriteAppShellHtml sets askHandover flag', async () => {
  const htmlOn = rewriteAppShellHtml('<html><head></head><body></body></html>', '/api/infinite-reader', { askHandover: true })
  assert.match(htmlOn, /"askHandover":true/)
  const htmlOff = rewriteAppShellHtml('<html><head></head><body></body></html>', '/api/infinite-reader')
  assert.doesNotMatch(htmlOff, /askHandover/)

  let handler!: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  const ctx = {
    webServer: {
      register: (def: { handler: typeof handler }) => {
        handler = def.handler
        return () => {}
      },
    },
  } as unknown as Context

  const { client: anonClient } = makeMockClient({ grant: null })
  registerWebProxy(ctx, anonClient, globalThis.fetch, undefined, undefined)
  const r401 = makeFakeRes()
  await handler(makeFakeReq('POST', '/api/infinite-reader/_handover', { bookId: 'b1', bookTitle: 'T' }), r401)
  assert.equal(r401.statusCode, 401)

  await withTempDir(async (stateDir) => {
    const { client } = makeMockClient({ grant: { userId: 'u1', token: 'tok' } })
    const mgr = new SessionHandoverManager({
      ctx: {
        get: (name: string) =>
          name === 'sessionData'
            ? { create: async () => ({ flush: async () => {}, close: async () => {} }) }
            : name === 'sessionController'
              ? { resolveAgent: async (id: string) => ({ agent: { id } }) }
              : undefined,
      } as unknown as Context,
      client,
      stateDir,
    })
    registerWebProxy(ctx, client, globalThis.fetch, undefined, mgr)

    const r400 = makeFakeRes()
    await handler(makeFakeReq('POST', '/api/infinite-reader/_handover', { bookId: '../bad', bookTitle: 'T' }), r400)
    assert.equal(r400.statusCode, 400)

    const r200 = makeFakeRes()
    await handler(makeFakeReq('POST', '/api/infinite-reader/_handover', { bookId: 'book_1', bookTitle: 'Dune' }), r200)
    assert.equal(r200.statusCode, 200)
    const json = JSON.parse(Buffer.concat(r200.chunks).toString('utf8')) as { sessionId: string; reused: boolean }
    assert.equal(json.reused, false)
    assert.ok(json.sessionId.startsWith('session-'))
  })
})

test('parseHandoverUserPrompt strips context boilerplate and extracts quoted selection', () => {
  const plain = parseHandoverUserPrompt('普通追问')
  assert.deepEqual(plain, { content: '普通追问' })

  const wrapped = parseHandoverUserPrompt(
    '[Infinite Reader 伴读上下文]\n书籍：《燃烧的大洋》\nbookId: b1\n\n摘录（第三章）：\n> 第一行\n> 第二行\n\n这段想表达什么？',
  )
  assert.deepEqual(wrapped, {
    content: '这段想表达什么？',
    selection: { text: '第一行\n第二行' },
  })
})

test('extractSyncMessageFromEvent and session/event listener mirror only new DSH messages to Cloudflare', async () => {
  const skippedSeed = extractSyncMessageFromEvent(
    'session-abc',
    { type: 'user/message', seq: 1, time: 10, data: { id: 'u0', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'old' }] } },
    { seededEventCount: 5 },
  )
  assert.equal(skippedSeed, null)

  const skippedCloudAssistant = extractSyncMessageFromEvent(
    'session-abc',
    {
      type: 'assistant/message',
      seq: 8,
      time: 20,
      data: { message: { id: 'a0', role: 'assistant', source: { kind: 'model', provider: 'infinite-reader', model: 'deepseek' }, content: [{ type: 'text', text: 'cloud' }] } },
    },
    { seededEventCount: 5 },
  )
  assert.equal(skippedCloudAssistant, null)

  await withTempDir(async (stateDir) => {
    const syncCalls: Array<{ path: string; body: { threadId: string; messages: Array<{ id: string; role: string; content: string; model?: string | null }> } }> = []
    let listener: ((...args: unknown[]) => void) | undefined
    const client = {
      config: { baseUrl: DEFAULT_BASE_URL, allowLoopbackHttp: false, requestTimeoutMs: 5000, cacheEnabled: true, maxCacheMb: 128, localAiMode: 'dsh' },
      readGrant: async () => ({ userId: 'u1', token: 'tok' }),
      requestJson: async (apiPath: string, init?: { body?: string }) => {
        if (apiPath.endsWith('/chat/sync')) {
          syncCalls.push({ path: apiPath, body: JSON.parse(init?.body ?? '{}') })
          return { ok: true, synced: 1 }
        }
        return { messages: [{ id: 'cloud-u1', role: 'user', content: 'old cloud' }] }
      },
    } as unknown as InfiniteReaderClient

    const services: Record<string, unknown> = {
      sessionData: {
        create: async () => ({ flush: async () => {}, close: async () => {} }),
      },
      sessionController: {
        resolveAgent: async (id: string) => ({ agent: { id } }),
      },
    }
    const ctx = {
      get: (name: string) => services[name],
      on: (_event: string, fn: (...args: unknown[]) => void) => {
        listener = fn
        return () => { listener = undefined }
      },
    } as unknown as Context

    const mgr = new SessionHandoverManager({ ctx, client, stateDir })
    const syncedEvents: Array<{ origin: string; userId: string; bookId: string; syncedAt: number }> = []
    const offSynced = mgr.onChatSynced((ev) => syncedEvents.push(ev))
    const dispose = mgr.attachSessionSyncListener()
    const created = await mgr.handoverBook('u1', { bookId: 'book-sync', bookTitle: 'Dune' })

    // Seeded events (turn/start=0, user/message=1, turn/end=2, session/title=3 -> seededEventCount=4) must be skipped; new events seq >= 4 must sync.
    listener?.({ id: created.sessionId }, {
      type: 'user/message',
      seq: 1,
      time: 1000,
      data: { id: 'cloud-u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'old cloud' }] },
    })
    listener?.({ id: created.sessionId }, {
      type: 'user/message',
      seq: 3,
      time: 1500,
      data: { id: 'seed-boundary', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'still inside seed' }] },
    })
    listener?.({ id: created.sessionId }, {
      type: 'user/message',
      seq: 5,
      time: 2000,
      data: { id: 'live-u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '新问题' }] },
    })
    listener?.({ id: created.sessionId }, {
      type: 'assistant/message',
      seq: 7,
      time: 3000,
      data: {
        message: {
          id: 'live-a1',
          role: 'assistant',
          source: { kind: 'model', provider: 'minimax', model: 'minimax-m4' },
          content: [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text: '新的回答' }],
        },
      },
    })
    // Empty tool-only step must be ignored.
    listener?.({ id: created.sessionId }, {
      type: 'assistant/message',
      seq: 6,
      time: 2500,
      data: {
        message: {
          id: 'live-tool',
          role: 'assistant',
          source: { kind: 'model', provider: 'minimax', model: 'minimax-m4' },
          content: [{ type: 'tool-call', id: 'tc1', name: 'infinite_reader_get_outline', arguments: '{}' }],
        },
      },
    })

    await mgr.flushPendingSync()
    offSynced()
    dispose()

    assert.equal(syncCalls.length, 1)
    assert.equal(syncCalls[0]!.path, '/api/books/book-sync/chat/sync')
    assert.equal(syncCalls[0]!.body.messages.length, 2)
    assert.equal(syncCalls[0]!.body.messages[0]!.role, 'user')
    assert.equal(syncCalls[0]!.body.messages[0]!.content, '新问题')
    assert.equal(syncCalls[0]!.body.messages[1]!.role, 'assistant')
    assert.equal(syncCalls[0]!.body.messages[1]!.content, '新的回答')
    assert.equal(syncCalls[0]!.body.messages[1]!.model, 'minimax-m4')
    assert.equal(syncedEvents.length, 1)
    assert.equal(syncedEvents[0]!.userId, 'u1')
    assert.equal(syncedEvents[0]!.bookId, 'book-sync')
    assert.equal(syncedEvents[0]!.origin, 'https://ereader.space')
  })
})

test('SessionHandoverManager auto-creates and reuses the Infinite Reader workspace', async () => {
  await withTempDir(async (root) => {
    const stateDir = path.join(root, 'state')
    const otherWsDir = path.join(root, 'other')
    await fs.mkdir(otherWsDir, { recursive: true })
    const workspaces: Array<{ id: string; title: string; path: string; attachSession: (sid: string) => Promise<void> }> = [
      { id: 'ws-other', title: 'Coding', path: otherWsDir, async attachSession() { throw new Error('must not attach to Coding workspace') } },
    ]
    const attached: Array<{ ws: string; sid: string; cwd: string }> = []
    let createCalls = 0
    let lastCwd = ''
    let lastTitle = ''

    const services: Record<string, unknown> = {
      sessionData: {
        async create(_id: string, meta: { cwd: string }, opts: { seed: Array<{ type: string; data?: { title?: string } }> }) {
          lastCwd = meta.cwd
          const titleEv = opts.seed.find((e) => e.type === 'session/title')
          lastTitle = titleEv?.data?.title ?? ''
          return { async flush() {}, async close() {} }
        },
      },
      sessionController: {
        async resolveAgent() {
          return { agent: {} }
        },
      },
      workspaceRegistry: {
        archivedSessionIds: [],
        list: () => workspaces,
        async create(dir: string, title?: string) {
          createCalls += 1
          const ws = {
            id: `ws-ir-${createCalls}`,
            title: title ?? '',
            path: dir,
            async attachSession(sid: string) {
              attached.push({ ws: ws.id, sid, cwd: lastCwd })
            },
          }
          workspaces.unshift(ws)
          return ws
        },
      },
    }
    const client = {
      config: { baseUrl: 'https://ereader.space' },
      requestJson: async () => ({ messages: [] }),
      readGrant: async () => ({ userId: 'u1' }),
    } as unknown as InfiniteReaderClient
    const ctx = { get: (name: string) => services[name] } as unknown as Context

    const mgr = new SessionHandoverManager({ ctx, client, stateDir })
    const first = await mgr.handoverBook('u1', { bookId: 'book-1', bookTitle: 'Burning Oceans' })
    const second = await mgr.handoverBook('u1', { bookId: 'book-2', bookTitle: 'Dune' })

    assert.equal(createCalls, 1)
    assert.equal(workspaces[0]!.title, 'Infinite Reader')
    assert.equal(first.title, 'Burning Oceans')
    assert.equal(second.title, 'Dune')
    assert.equal(lastTitle, 'Dune')
    assert.equal(attached.length, 2)
    assert.equal(attached[0]!.ws, 'ws-ir-1')
    assert.equal(attached[1]!.ws, 'ws-ir-1')
    assert.equal(attached[0]!.cwd, attached[1]!.cwd)
  })
})

test('SessionHandoverManager creates Infinite Reader workspace and moves reused DSH 0.4 sessions into it', async () => {
  await withTempDir(async (root) => {
    const stateDir = path.join(root, 'state')
    const defaultDir = path.join(root, 'default')
    await fs.mkdir(defaultDir, { recursive: true })
    const defaultMembers = new Set<string>()
    const irMembers = new Set<string>()
    const envDirs = new Map<string, string>([['env-default', defaultDir]])
    let irCreated = 0

    const defaultWs = {
      id: 'ws-default',
      title: '默认工作区',
      defaultEnvironmentId: 'env-default',
      get sessionIds() { return [...defaultMembers] },
      async attachSession(sid: string) { defaultMembers.add(sid) },
      async detachSession(sid: string) { defaultMembers.delete(sid) },
    }
    const workspaces: Array<typeof defaultWs> = [defaultWs]

    const services: Record<string, unknown> = {
      sessionData: {
        async create() { return { async flush() {}, async close() {} } },
      },
      sessionController: {
        async resolveAgent() { return { agent: {} } },
      },
      workspaceRegistry: {
        archivedSessionIds: [],
        environments: { mainDirectory: (id: string) => envDirs.get(id) ?? defaultDir },
        list: () => workspaces,
        resolveBySession: (sid: string) => workspaces.find((w) => w.sessionIds.includes(sid)),
        async create(dir: string, title?: string) {
          irCreated += 1
          const envId = `env-ir-${irCreated}`
          envDirs.set(envId, dir)
          const ws = {
            id: `ws-ir-${irCreated}`,
            title: title ?? '',
            defaultEnvironmentId: envId,
            get sessionIds() { return [...irMembers] },
            async attachSession(sid: string) { irMembers.add(sid) },
            async detachSession(sid: string) { irMembers.delete(sid) },
          }
          workspaces.unshift(ws)
          return ws
        },
      },
    }
    const client = {
      config: { baseUrl: 'https://ereader.space' },
      requestJson: async () => ({ messages: [] }),
      readGrant: async () => ({ userId: 'u1' }),
    } as unknown as InfiniteReaderClient
    const ctx = { get: (name: string) => services[name] } as unknown as Context

    // Simulate a legacy mapping pointing to a session living inside 默认工作区.
    await fs.mkdir(stateDir, { recursive: true })
    await fs.writeFile(
      path.join(stateDir, 'sessions.json'),
      JSON.stringify({
        version: 1,
        entries: {
          'https://ereader.space\0u1\0book-legacy': {
            sessionId: 'session-legacy-1',
            bookId: 'book-legacy',
            bookTitle: '燃烧的大洋',
            createdAt: 1,
            updatedAt: 1,
            importedCount: 0,
            seededEventCount: 1,
          },
        },
      }),
    )
    defaultMembers.add('session-legacy-1')

    const mgr = new SessionHandoverManager({ ctx, client, stateDir })
    const res = await mgr.handoverBook('u1', { bookId: 'book-legacy', bookTitle: '燃烧的大洋' })
    assert.equal(res.reused, true)
    assert.equal(res.warning, undefined)
    assert.equal(irCreated, 1)
    assert.equal(defaultMembers.has('session-legacy-1'), false)
    assert.equal(irMembers.has('session-legacy-1'), true)
  })
})

test('SessionHandoverManager falls back to workspace.path on DSH 0.3 hosts without environments.mainDirectory', async () => {
  await withTempDir(async (root) => {
    const stateDir = path.join(root, 'state')
    const wsDir = path.join(root, 'ws')
    await fs.mkdir(wsDir, { recursive: true })
    const realWsDir = await fs.realpath(wsDir)

    let createdCwd = ''
    let attached = false
    const services: Record<string, unknown> = {
      sessionData: {
        async create(_id: string, meta: { cwd: string }) {
          createdCwd = meta.cwd
          return { async flush() {}, async close() {} }
        },
      },
      sessionController: {
        async resolveAgent() {
          return { agent: {} }
        },
      },
      workspaceRegistry: {
        archivedSessionIds: [],
        list: () => [{
          id: 'ws-03',
          path: wsDir,
          async attachSession() {
            assert.equal(createdCwd, realWsDir)
            attached = true
          },
        }],
      },
    }
    const client = {
      config: { baseUrl: 'https://ereader.space' },
      requestJson: async () => ({ messages: [] }),
      readGrant: async () => ({ userId: 'u1' }),
    } as unknown as InfiniteReaderClient
    const ctx = { get: (name: string) => services[name] } as unknown as Context

    const mgr = new SessionHandoverManager({ ctx, client, stateDir })
    const res = await mgr.handoverBook('u1', { bookId: 'book-03', bookTitle: 'Legacy WS' })
    assert.equal(createdCwd, realWsDir)
    assert.equal(attached, true)
    assert.equal(res.warning, 'workspace_create_unavailable')
  })
})
