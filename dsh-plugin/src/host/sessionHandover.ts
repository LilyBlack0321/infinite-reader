import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {
  HandoverAskRequest,
  HandoverAskResponse,
  HandoverCitation,
  HandoverCloudMessage,
} from '../types.ts'
import type { InfiniteReaderClient } from './client.ts'

export const SESSION_FORMAT_VERSION = 4
export const READING_WORKSPACE_TITLE = 'Infinite Reader'
const MAX_TITLE_CHARS = 60
const MAX_SELECTION_QUOTE_CHARS = 2400
const HISTORY_FETCH_TIMEOUT_MS = 8000
const SYNC_DEBOUNCE_MS = 350
const SYNC_BATCH_SIZE = 50
const HANDOVER_CONTEXT_PREFIX = '[Infinite Reader 伴读上下文]\n'

export interface ChatSyncedEvent {
  readonly origin: string
  readonly userId: string
  readonly bookId: string
  readonly syncedAt: number
}

export interface SyncChatMessage {
  readonly id: string
  readonly role: 'user' | 'assistant'
  readonly content: string
  readonly selection?: { readonly text: string } | null
  readonly model?: string | null
  readonly createdAt: number
}

interface StoredSessionMapping {
  readonly sessionId: string
  readonly bookId: string
  readonly bookTitle: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly importedCount: number
  readonly seededEventCount?: number
}

interface ReverseSessionEntry {
  readonly origin: string
  readonly userId: string
  readonly bookId: string
  readonly seededEventCount?: number
}

interface SessionMappingFile {
  version: 1
  entries: Record<string, StoredSessionMapping>
}

interface MinimalSessionHeaderMeta {
  readonly cwd: string
  readonly isSeeded: false
  readonly createdAt?: number
}

interface MinimalWritableSessionData {
  flush?(): Promise<void>
  close(): Promise<void>
}

interface MinimalSessionDataService {
  create(
    id: string,
    meta: MinimalSessionHeaderMeta,
    options: { seed: readonly Record<string, unknown>[] },
  ): Promise<MinimalWritableSessionData>
}

interface MinimalSessionController {
  resolveAgent(
    sessionId: string,
  ): Promise<
    | { readonly agent: unknown }
    | { readonly error: { readonly code?: string; readonly message?: string } }
  >
}

interface MinimalWorkspace {
  readonly id: string
  readonly title?: string
  readonly path?: string
  readonly defaultEnvironmentId?: string
  readonly sessionIds?: readonly string[]
  attachSession(sessionId: string): Promise<void>
  detachSession?(sessionId: string): Promise<void>
}

interface MinimalWorkspaceRegistry {
  readonly archivedSessionIds?: readonly string[]
  readonly environments?: {
    mainDirectory(envId: string): string
  }
  get?(id: string): MinimalWorkspace | undefined
  list?(): readonly MinimalWorkspace[]
  resolveBySession?(sessionId: string): MinimalWorkspace | undefined
  create?(path: string, title?: string): Promise<MinimalWorkspace>
}

interface MinimalFsService {
  resolve(p: string): Promise<string>
  processPath(p: string): string
}

/**
 * Default directory for durable plugin state (separate from `<DSH_HOME>/cache/infinite-reader`
 * so clearing the offline disk cache never drops book-to-session mappings).
 */
export function defaultStateRoot(dshHomePath?: (...segments: string[]) => string): string {
  if (typeof dshHomePath === 'function') {
    return dshHomePath('infinite-reader')
  }
  const home = process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh')
  return path.join(home, 'infinite-reader')
}

export function formatBookSessionTitle(bookTitle: string): string {
  const cleaned = bookTitle.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() || READING_WORKSPACE_TITLE
  if (cleaned.length <= MAX_TITLE_CHARS) return cleaned
  return `${cleaned.slice(0, Math.max(4, MAX_TITLE_CHARS - 1))}…`
}

function formatCitationsFooter(citations: readonly HandoverCitation[] | undefined): string {
  if (!citations || citations.length === 0) return ''
  const lines: string[] = []
  for (const c of citations) {
    if (c.kind === 'web' && c.url) {
      lines.push(`- [${c.n}] [Web: ${c.title || c.url}](${c.url})`)
    } else {
      const book = c.bookTitle ? `《${c.bookTitle}》` : ''
      const chapter = c.chapterTitle || (typeof c.chapterIndex === 'number' ? `Section ${c.chapterIndex + 1}` : '')
      const label = [book, chapter].filter(Boolean).join(' · ')
      if (label) lines.push(`- [${c.n}] ${label}`)
    }
  }
  if (lines.length === 0) return ''
  return `\n\n---\n**参考出处**\n${lines.join('\n')}`
}

function formatUserHistoryText(msg: HandoverCloudMessage): string {
  const sel = msg.selection?.text?.trim()
  const body = msg.content.trim()
  if (!sel) return body
  const clipped = sel.length > MAX_SELECTION_QUOTE_CHARS ? `${sel.slice(0, MAX_SELECTION_QUOTE_CHARS - 1)}…` : sel
  const quoted = clipped.split(/\r?\n/).map((line) => `> ${line}`).join('\n')
  return body ? `${quoted}\n\n${body}` : quoted
}

function formatAssistantHistoryText(msg: HandoverCloudMessage): string {
  return `${msg.content.trim()}${formatCitationsFooter(msg.citations)}`
}

function assistantStreamRecords(text: string): Record<string, unknown>[] {
  return [
    { type: 'chunk', time: 0, chunk: { type: 'block-start', index: 0, blockType: 'text' } },
    { type: 'text-chunks', time0: 0, index: 0, dt: [], texts: [text] },
    { type: 'chunk', time: 0, chunk: { type: 'block-end', index: 0, block: { type: 'text', text } } },
    { type: 'chunk', time: 0, chunk: { type: 'finish', reason: { kind: 'stop' } } },
  ]
}

function shortSessionHash(sessionId: string): string {
  return crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 12)
}

/**
 * Strip the DSH handover context header and extract any quoted excerpt block
 * so synced user messages render cleanly on the web Infinite Reader chat UI.
 */
export function parseHandoverUserPrompt(rawText: string): { content: string; selection?: { text: string } } {
  const trimmed = rawText.trim()
  if (!trimmed.startsWith(HANDOVER_CONTEXT_PREFIX)) {
    return { content: trimmed }
  }
  const sections = trimmed.split(/\r?\n\r?\n/)
  let idx = 1
  let selectionText: string | undefined
  if (idx < sections.length) {
    const next = sections[idx]!
    const match = /^摘录(?:（[^）]*）)?：\r?\n([\s\S]+)$/.exec(next)
    if (match) {
      const lines = match[1]!.split(/\r?\n/)
      if (lines.every((line) => line.startsWith('>'))) {
        selectionText = lines.map((line) => line.replace(/^>\s?/, '')).join('\n').trim()
        idx += 1
      }
    }
  }
  const body = sections.slice(idx).join('\n\n').trim()
  if (selectionText) {
    return { content: body || selectionText, selection: { text: selectionText.slice(0, 20_000) } }
  }
  return { content: body || trimmed }
}

function extractTextBlocks(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as { type?: unknown }).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      const text = (block as { text: string }).text
      if (text.trim()) parts.push(text)
    }
  }
  return parts.join('\n\n').trim()
}

/**
 * Extract a D1-syncable user/assistant message from a DSH `session/event` record,
 * ignoring synthetic injections, tool calls, reasoning blocks, and cloud-imported rows.
 */
export function extractSyncMessageFromEvent(
  sessionId: string,
  event: Record<string, unknown>,
  options?: { seededEventCount?: number; skipIds?: ReadonlySet<string> },
): SyncChatMessage | null {
  const type = event.type
  const seq = typeof event.seq === 'number' && Number.isSafeInteger(event.seq) && event.seq >= 0 ? event.seq : null
  if (seq === null) return null
  if (options?.seededEventCount !== undefined && seq < options.seededEventCount) return null
  const createdAt =
    typeof event.time === 'number' && Number.isSafeInteger(event.time) && event.time >= 0
      ? event.time
      : Date.now()
  const syncId = `dsh:${shortSessionHash(sessionId)}:${seq}`

  if (type === 'user/message') {
    const data = event.data as Record<string, unknown> | undefined
    if (!data || typeof data !== 'object') return null
    const source = data.source as { kind?: unknown; provider?: unknown } | undefined
    if (source?.kind !== 'user') return null
    const originalId = typeof data.id === 'string' ? data.id : ''
    if (originalId && options?.skipIds?.has(originalId)) return null
    const rawText = extractTextBlocks(data.content)
    if (!rawText) return null
    const parsed = parseHandoverUserPrompt(rawText)
    return {
      id: syncId,
      role: 'user',
      content: parsed.content.slice(0, 100_000),
      ...(parsed.selection ? { selection: parsed.selection } : {}),
      createdAt,
    }
  }

  if (type === 'assistant/message') {
    const data = event.data as Record<string, unknown> | undefined
    const message = data?.message as Record<string, unknown> | undefined
    if (!message || typeof message !== 'object') return null
    const source = message.source as { kind?: unknown; provider?: unknown; model?: unknown } | undefined
    if (source?.provider === 'infinite-reader') return null
    const originalId = typeof message.id === 'string' ? message.id : ''
    if (originalId && options?.skipIds?.has(originalId)) return null
    const text = extractTextBlocks(message.content)
    if (!text) return null
    const model = typeof source?.model === 'string' && source.model.trim() ? source.model.trim().slice(0, 120) : null
    return {
      id: syncId,
      role: 'assistant',
      content: text.slice(0, 100_000),
      model,
      createdAt,
    }
  }

  return null
}

function parseMappingKey(key: string): { origin: string; userId: string; bookId: string } | null {
  const parts = key.split('\0')
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null
  return { origin: parts[0], userId: parts[1], bookId: parts[2] }
}

/**
 * Convert Infinite Reader cloud `chat_messages` into strictly validated DSH v4 native
 * session seed events (contiguous `seq` from 0, valid `surfaceOp`, `turn`/`step` envelopes,
 * embedded assistant stream records, and a `session/title` record).
 */
export function buildNativeHandoverSeed(
  messages: readonly HandoverCloudMessage[],
  title: string,
  fallbackTime = Date.now(),
): { seed: Record<string, unknown>[]; importedCount: number } {
  const seed: Record<string, unknown>[] = []
  let seq = 0
  let turn = 0
  let importedCount = 0
  let lastTime = Number.isSafeInteger(fallbackTime) && fallbackTime >= 0 ? fallbackTime : Date.now()

  const nextTime = (candidate?: number): number => {
    if (typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 0) {
      lastTime = Math.max(lastTime, candidate)
      return candidate
    }
    return lastTime
  }

  let openTurn = false
  let openTurnNum = 0
  const closeTurn = (reason: 'completed' | 'interrupted', time: number): void => {
    if (!openTurn) return
    seed.push({
      type: 'turn/end',
      data: { turn: openTurnNum, reason: { kind: reason } },
      seq: seq++,
      time,
    })
    openTurn = false
  }

  for (const msg of messages) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue
    if (typeof msg.content !== 'string' || (!msg.content.trim() && !msg.selection?.text?.trim())) continue
    const msgId = msg.id && msg.id.trim() ? msg.id.trim() : `ir-${crypto.randomUUID()}`
    const msgTime = nextTime(msg.createdAt)

    if (msg.role === 'user') {
      closeTurn('completed', msgTime)
      turn += 1
      openTurn = true
      openTurnNum = turn
      const text = formatUserHistoryText(msg)
      seed.push({
        type: 'turn/start',
        data: { turn },
        seq: seq++,
        time: msgTime,
      })
      seed.push({
        type: 'user/message',
        data: {
          id: msgId,
          role: 'user',
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        },
        surfaceOp: 'append',
        seq: seq++,
        time: msgTime,
      })
      importedCount += 1
    } else {
      const text = formatAssistantHistoryText(msg)
      if (!openTurn) {
        turn += 1
        openTurn = true
        openTurnNum = turn
        seed.push({
          type: 'turn/start',
          data: { turn },
          seq: seq++,
          time: msgTime,
        })
      }
      seed.push({
        type: 'step/start',
        data: { turn: openTurnNum, step: 1 },
        seq: seq++,
        time: msgTime,
      })
      seed.push({
        type: 'assistant/message',
        data: {
          turn: openTurnNum,
          step: 1,
          message: {
            id: msgId,
            role: 'assistant',
            content: [{ type: 'text', text }],
            source: {
              kind: 'model',
              provider: 'infinite-reader',
              model: msg.model && msg.model.trim() ? msg.model.trim() : 'deepseek',
            },
          },
          stream: assistantStreamRecords(text),
          ...(msg.interrupted ? { interrupted: true } : {}),
        },
        surfaceOp: 'append',
        seq: seq++,
        time: msgTime,
      })
      seed.push({
        type: 'step/end',
        data: { turn: openTurnNum, step: 1 },
        seq: seq++,
        time: msgTime,
      })
      closeTurn(msg.interrupted ? 'interrupted' : 'completed', msgTime)
      importedCount += 1
    }
  }

  closeTurn('completed', lastTime)

  seed.push({
    type: 'session/title',
    data: {
      title,
      messageSeqs: [],
      source: { kind: 'user' },
    },
    seq: seq++,
    time: lastTime,
  })

  return { seed, importedCount }
}

export class HandoverUnavailableError extends Error {
  readonly code = 'HANDOVER_UNAVAILABLE'
  constructor(message: string) {
    super(message)
  }
}

export interface SessionHandoverOptions {
  readonly ctx: Context
  readonly client: InfiniteReaderClient
  readonly stateDir: string
}

/**
 * Manages durable `bookId -> dshSessionId` mappings and creates native DSH Sessions
 * seeded with the book's existing Infinite Reader cloud conversation via `sessionData.create()`
 * + `sessionController.resolveAgent()` (falling back to `agents.createFromData()` if needed).
 */
export class SessionHandoverManager {
  private readonly ctx: Context
  private readonly client: InfiniteReaderClient
  private readonly stateDir: string
  private readonly mapPath: string
  private readonly inFlight = new Map<string, Promise<HandoverAskResponse>>()
  private readonly reverseMap = new Map<string, ReverseSessionEntry>()
  private readonly pendingSync = new Map<string, Map<string, SyncChatMessage>>()
  private readonly syncTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly syncInFlight = new Map<string, Promise<void>>()
  private readonly syncListeners = new Set<(event: ChatSyncedEvent) => void>()
  private readonly backfilled = new Set<string>()
  private workspaceInFlight: Promise<MinimalWorkspace | undefined> | null = null
  private reverseLoaded = false
  private writeChain: Promise<void> = Promise.resolve()

  constructor(opts: SessionHandoverOptions) {
    this.ctx = opts.ctx
    this.client = opts.client
    this.stateDir = opts.stateDir
    this.mapPath = path.join(opts.stateDir, 'sessions.json')
  }

  private getService<T>(name: string): T | undefined {
    try {
      const ctxAny = this.ctx as unknown as { get?: (key: string) => unknown }
      return ctxAny.get?.(name) as T | undefined
    } catch {
      return undefined
    }
  }

  isAvailable(): boolean {
    const sessionData = this.getService<MinimalSessionDataService>('sessionData')
    const sessionController = this.getService<MinimalSessionController>('sessionController')
    return Boolean(sessionData && sessionController)
  }

  onChatSynced(listener: (event: ChatSyncedEvent) => void): () => void {
    this.syncListeners.add(listener)
    return () => {
      this.syncListeners.delete(listener)
    }
  }

  private emitChatSynced(event: ChatSyncedEvent): void {
    for (const listener of this.syncListeners) {
      try {
        listener(event)
      } catch {
        /* ignore subscriber errors so sync never breaks */
      }
    }
  }

  private mappingKey(origin: string, userId: string, bookId: string): string {
    return `${origin}\0${userId}\0${bookId}`
  }

  private async readMappings(): Promise<SessionMappingFile> {
    try {
      const raw = await fs.readFile(this.mapPath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<SessionMappingFile>
      if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
        return { version: 1, entries: { ...parsed.entries } }
      }
    } catch {
      /* missing or unreadable; start fresh */
    }
    return { version: 1, entries: {} }
  }

  async listSessionsForUser(
    origin: string,
    userId: string,
  ): Promise<Record<string, { bookId: string; bookTitle: string }>> {
    const data = await this.readMappings()
    const out: Record<string, { bookId: string; bookTitle: string }> = {}
    for (const [key, entry] of Object.entries(data.entries)) {
      const parsed = parseMappingKey(key)
      if (!parsed || parsed.origin !== origin || parsed.userId !== userId) continue
      if (!entry?.sessionId || !entry?.bookId) continue
      out[entry.sessionId] = { bookId: entry.bookId, bookTitle: entry.bookTitle || entry.bookId }
    }
    return out
  }

  private async saveMapping(key: string, entry: StoredSessionMapping): Promise<void> {
    const parsedKey = parseMappingKey(key)
    if (parsedKey) {
      this.reverseMap.set(entry.sessionId, {
        ...parsedKey,
        ...(entry.seededEventCount !== undefined ? { seededEventCount: entry.seededEventCount } : {}),
      })
    }
    const task = this.writeChain.then(async () => {
      await fs.mkdir(this.stateDir, { recursive: true, mode: 0o700 })
      const data = await this.readMappings()
      data.entries[key] = entry
      const tmp = `${this.mapPath}.${process.pid}.${crypto.randomUUID()}.tmp`
      await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
      await fs.rename(tmp, this.mapPath)
    })
    this.writeChain = task.catch(() => undefined)
    await task
  }

  private async deleteMapping(key: string): Promise<void> {
    const task = this.writeChain.then(async () => {
      const data = await this.readMappings()
      const removed = data.entries[key]
      if (!removed) return
      this.reverseMap.delete(removed.sessionId)
      delete data.entries[key]
      await fs.mkdir(this.stateDir, { recursive: true, mode: 0o700 })
      const tmp = `${this.mapPath}.${process.pid}.${crypto.randomUUID()}.tmp`
      await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
      await fs.rename(tmp, this.mapPath)
    })
    this.writeChain = task.catch(() => undefined)
    await task
  }

  private async ensureReverseMapLoaded(): Promise<void> {
    if (this.reverseLoaded) return
    this.reverseLoaded = true
    const data = await this.readMappings()
    for (const [key, entry] of Object.entries(data.entries)) {
      const parsedKey = parseMappingKey(key)
      if (!parsedKey || !entry?.sessionId) continue
      this.reverseMap.set(entry.sessionId, {
        ...parsedKey,
        ...(entry.seededEventCount !== undefined ? { seededEventCount: entry.seededEventCount } : {}),
      })
    }
  }

  private queueSyncMessage(entry: ReverseSessionEntry, msg: SyncChatMessage): void {
    const mapKey = this.mappingKey(entry.origin, entry.userId, entry.bookId)
    let bucket = this.pendingSync.get(mapKey)
    if (!bucket) {
      bucket = new Map()
      this.pendingSync.set(mapKey, bucket)
    }
    bucket.set(msg.id, msg)
    if (this.syncTimers.has(mapKey)) return
    const timer = setTimeout(() => {
      this.syncTimers.delete(mapKey)
      void this.flushSyncBucket(mapKey, entry.origin, entry.userId, entry.bookId)
    }, SYNC_DEBOUNCE_MS)
    if (typeof timer.unref === 'function') timer.unref()
    this.syncTimers.set(mapKey, timer)
  }

  private async flushSyncBucket(mapKey: string, origin: string, userId: string, bookId: string): Promise<void> {
    const prev = this.syncInFlight.get(mapKey) ?? Promise.resolve()
    const run = prev.then(async () => {
      const bucket = this.pendingSync.get(mapKey)
      if (!bucket || bucket.size === 0) return
      const grant = await this.client.readGrant().catch(() => null)
      if (!grant || grant.userId !== userId || this.client.config.baseUrl !== origin) {
        this.pendingSync.delete(mapKey)
        return
      }
      const batch = [...bucket.values()].sort((a, b) => a.createdAt - b.createdAt).slice(0, SYNC_BATCH_SIZE)
      try {
        const res = await this.client.requestJson<{ ok: true; synced?: number }>(
          `/api/books/${encodeURIComponent(bookId)}/chat/sync`,
          {
            method: 'POST',
            body: JSON.stringify({ threadId: 'default', messages: batch }),
            signal: AbortSignal.timeout(HISTORY_FETCH_TIMEOUT_MS),
          },
        )
        for (const msg of batch) bucket.delete(msg.id)
        if (bucket.size === 0) this.pendingSync.delete(mapKey)
        else this.scheduleImmediateFlush(mapKey, origin, userId, bookId)
        if (batch.length > 0 && (res?.synced ?? batch.length) > 0) {
          this.emitChatSynced({ origin, userId, bookId, syncedAt: Date.now() })
        }
      } catch {
        /* best effort: keep DSH conversation unaffected when offline or server unavailable */
      }
    })
    this.syncInFlight.set(mapKey, run)
    try {
      await run
    } finally {
      if (this.syncInFlight.get(mapKey) === run) this.syncInFlight.delete(mapKey)
    }
  }

  private scheduleImmediateFlush(mapKey: string, origin: string, userId: string, bookId: string): void {
    if (this.syncTimers.has(mapKey)) return
    const timer = setTimeout(() => {
      this.syncTimers.delete(mapKey)
      void this.flushSyncBucket(mapKey, origin, userId, bookId)
    }, SYNC_DEBOUNCE_MS)
    if (typeof timer.unref === 'function') timer.unref()
    this.syncTimers.set(mapKey, timer)
  }

  async flushPendingSync(): Promise<void> {
    for (const [mapKey, timer] of this.syncTimers.entries()) {
      clearTimeout(timer)
      this.syncTimers.delete(mapKey)
      const parsed = parseMappingKey(mapKey)
      if (parsed) {
        await this.flushSyncBucket(mapKey, parsed.origin, parsed.userId, parsed.bookId)
      }
    }
    await Promise.allSettled([...this.syncInFlight.values()])
  }

  /**
   * Listen to DSH `session/event` updates and mirror new user/assistant messages from
   * Infinite Reader-linked sessions back into Cloudflare D1 `chat_messages` so the web
   * reader shows the same companion conversation.
   */
  attachSessionSyncListener(): () => void {
    void this.ensureReverseMapLoaded().catch(() => undefined)
    const ctxAny = this.ctx as unknown as {
      on?: (event: string, listener: (...args: unknown[]) => void) => (() => void) | undefined
    }
    if (typeof ctxAny.on !== 'function') return () => {}
    const dispose = ctxAny.on('session/event', (session: unknown, event: unknown) => {
      if (!session || typeof session !== 'object' || !event || typeof event !== 'object') return
      const sessionId = (session as { id?: unknown }).id
      if (typeof sessionId !== 'string' || !sessionId) return
      const entry = this.reverseMap.get(sessionId)
      if (!entry) return
      if (entry.origin !== this.client.config.baseUrl) return
      const msg = extractSyncMessageFromEvent(sessionId, event as Record<string, unknown>, {
        seededEventCount: entry.seededEventCount,
      })
      if (!msg) return
      this.queueSyncMessage(entry, msg)
    })
    return () => {
      for (const timer of this.syncTimers.values()) clearTimeout(timer)
      this.syncTimers.clear()
      try {
        dispose?.()
      } catch {
        /* ignore disposer error */
      }
    }
  }

  private async backfillSessionFromAgent(
    mapping: StoredSessionMapping,
    agent: unknown,
    key: string,
  ): Promise<void> {
    if (this.backfilled.has(mapping.sessionId)) return
    this.backfilled.add(mapping.sessionId)
    const parsedKey = parseMappingKey(key)
    if (!parsedKey || parsedKey.origin !== this.client.config.baseUrl) return
    const session = (agent as { session?: { readonlyView?: () => { readEvents?: () => Promise<readonly Record<string, unknown>[]> } } } | null)?.session
    const readEvents = session?.readonlyView?.().readEvents
    if (typeof readEvents !== 'function') return
    try {
      const events = await readEvents.call(session!.readonlyView!())
      if (!Array.isArray(events) || events.length === 0) return
      let skipIds: Set<string> | undefined
      if (mapping.seededEventCount === undefined) {
        try {
          const history = await this.client.requestJson<{ messages?: Array<{ id?: string }> }>(
            `/api/books/${encodeURIComponent(mapping.bookId)}/chat?threadId=default`,
            { signal: AbortSignal.timeout(HISTORY_FETCH_TIMEOUT_MS) },
          )
          skipIds = new Set(
            (history?.messages ?? [])
              .map((m) => m.id)
              .filter((id): id is string => typeof id === 'string' && id.length > 0),
          )
        } catch {
          return
        }
      }
      const batch: SyncChatMessage[] = []
      for (const ev of events) {
        const msg = extractSyncMessageFromEvent(mapping.sessionId, ev, {
          seededEventCount: mapping.seededEventCount,
          skipIds,
        })
        if (msg) batch.push(msg)
      }
      const entry: ReverseSessionEntry = {
        ...parsedKey,
        ...(mapping.seededEventCount !== undefined ? { seededEventCount: mapping.seededEventCount } : {}),
      }
      for (const msg of batch) this.queueSyncMessage(entry, msg)
    } catch {
      /* best effort backfill */
    }
  }

  private rawWorkspaceCwd(
    workspaceRegistry: MinimalWorkspaceRegistry | undefined,
    workspace: MinimalWorkspace | undefined,
  ): string | undefined {
    if (!workspace) return undefined
    if (workspace.defaultEnvironmentId && workspaceRegistry?.environments?.mainDirectory) {
      try {
        const dir = workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
        if (dir && dir.trim()) return dir.trim()
      } catch {
        /* try legacy workspace.path */
      }
    }
    if (typeof workspace.path === 'string' && workspace.path.trim()) {
      return workspace.path.trim()
    }
    return undefined
  }

  private async canonicalizeDir(dir: string): Promise<string> {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const fsService = this.getService<MinimalFsService>('fs')
    try {
      return fsService ? fsService.processPath(await fsService.resolve(dir)) : await fs.realpath(dir)
    } catch {
      return dir
    }
  }

  private async ensureReadingWorkspace(
    workspaceRegistry: MinimalWorkspaceRegistry,
    defaultDir: string,
    warnings: string[],
  ): Promise<MinimalWorkspace | undefined> {
    if (this.workspaceInFlight) return this.workspaceInFlight
    const task = (async (): Promise<MinimalWorkspace | undefined> => {
      const existingList = workspaceRegistry.list?.() ?? []
      for (const ws of existingList) {
        const rawDir = this.rawWorkspaceCwd(workspaceRegistry, ws)
        if (rawDir) {
          const canonical = await fs.realpath(rawDir).catch(() => rawDir)
          if (canonical === defaultDir) return ws
        }
      }
      const byTitle = existingList.find((ws) => ws.title === READING_WORKSPACE_TITLE)
      if (byTitle) return byTitle
      if (typeof workspaceRegistry.create === 'function') {
        try {
          return await workspaceRegistry.create(defaultDir, READING_WORKSPACE_TITLE)
        } catch (err) {
          warnings.push(`workspace_create_failed:${err instanceof Error ? err.message : String(err)}`)
        }
      } else {
        warnings.push('workspace_create_unavailable')
      }
      return existingList[0]
    })().finally(() => {
      this.workspaceInFlight = null
    })
    this.workspaceInFlight = task
    return task
  }

  private async resolveTargetWorkspaceAndCwd(
    requestedWorkspaceId?: string,
    warnings: string[] = [],
  ): Promise<{
    workspace: MinimalWorkspace | undefined
    cwd: string
  }> {
    const workspaceRegistry = this.getService<MinimalWorkspaceRegistry>('workspaceRegistry')
    const defaultDir = await this.canonicalizeDir(path.join(this.stateDir, 'reading-workspace'))
    let workspace: MinimalWorkspace | undefined
    if (workspaceRegistry) {
      if (requestedWorkspaceId) {
        workspace = workspaceRegistry.get?.(requestedWorkspaceId)
      }
      if (!workspace) {
        workspace = await this.ensureReadingWorkspace(workspaceRegistry, defaultDir, warnings)
      }
    } else {
      warnings.push('workspace_registry_unavailable')
    }

    const wsCwd = this.rawWorkspaceCwd(workspaceRegistry, workspace)
    const cwd = wsCwd ? await this.canonicalizeDir(wsCwd) : defaultDir
    return { workspace, cwd }
  }

  private findOwningWorkspace(
    workspaceRegistry: MinimalWorkspaceRegistry | undefined,
    sessionId: string,
  ): MinimalWorkspace | undefined {
    if (!workspaceRegistry) return undefined
    const direct = workspaceRegistry.resolveBySession?.(sessionId)
    if (direct) return direct
    return workspaceRegistry.list?.().find((ws) => ws.sessionIds?.includes(sessionId))
  }

  private async ensureSessionInWorkspace(
    workspaceRegistry: MinimalWorkspaceRegistry | undefined,
    targetWorkspace: MinimalWorkspace | undefined,
    sessionId: string,
    warnings: string[],
  ): Promise<void> {
    if (!targetWorkspace) return
    const owner = this.findOwningWorkspace(workspaceRegistry, sessionId)
    if (owner?.id === targetWorkspace.id) return
    if (!owner) {
      try {
        await targetWorkspace.attachSession(sessionId)
      } catch (err) {
        warnings.push(`workspace_attach_failed:${err instanceof Error ? err.message : String(err)}`)
      }
      return
    }
    // DSH 0.4+ decouples workspace membership from session cwd, so moving legacy
    // sessions into the Infinite Reader workspace preserves their full log safely.
    if (workspaceRegistry?.environments && typeof owner.detachSession === 'function') {
      try {
        await owner.detachSession(sessionId)
      } catch (err) {
        warnings.push(`workspace_move_failed:${err instanceof Error ? err.message : String(err)}`)
        return
      }
      try {
        await targetWorkspace.attachSession(sessionId)
      } catch (err) {
        await owner.attachSession(sessionId).catch(() => undefined)
        warnings.push(`workspace_move_failed:${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  async handoverBook(
    userId: string,
    request: HandoverAskRequest,
    signal?: AbortSignal,
  ): Promise<HandoverAskResponse> {
    const key = this.mappingKey(this.client.config.baseUrl, userId, request.bookId)
    const pending = this.inFlight.get(key)
    if (pending) return pending
    const run = this.performHandover(key, request, signal).finally(() => {
      if (this.inFlight.get(key) === run) this.inFlight.delete(key)
    })
    this.inFlight.set(key, run)
    return run
  }

  private async performHandover(
    key: string,
    request: HandoverAskRequest,
    signal?: AbortSignal,
  ): Promise<HandoverAskResponse> {
    const sessionData = this.getService<MinimalSessionDataService>('sessionData')
    const sessionController = this.getService<MinimalSessionController>('sessionController')
    if (!sessionData || !sessionController) {
      throw new HandoverUnavailableError('This DSH host does not expose sessionData/sessionController for session handover.')
    }

    const workspaceRegistry = this.getService<MinimalWorkspaceRegistry>('workspaceRegistry')
    const mappings = await this.readMappings()
    const existing = request.forceNew ? undefined : mappings.entries[key]

    if (existing) {
      const archived = workspaceRegistry?.archivedSessionIds?.includes(existing.sessionId) === true
      if (!archived) {
        const resolved = await sessionController.resolveAgent(existing.sessionId)
        if ('agent' in resolved) {
          const reuseWarnings: string[] = []
          const { workspace } = await this.resolveTargetWorkspaceAndCwd(request.workspaceId, reuseWarnings)
          await this.ensureSessionInWorkspace(workspaceRegistry, workspace, existing.sessionId, reuseWarnings)
          const updated: StoredSessionMapping = {
            ...existing,
            bookTitle: request.bookTitle || existing.bookTitle,
            updatedAt: Date.now(),
          }
          await this.saveMapping(key, updated)
          void this.backfillSessionFromAgent(updated, resolved.agent, key)
          return {
            sessionId: existing.sessionId,
            reused: true,
            importedCount: 0,
            title: formatBookSessionTitle(updated.bookTitle),
            ...(reuseWarnings.length > 0 ? { warning: reuseWarnings.join(',') } : {}),
          }
        }
        if (resolved.error?.code && resolved.error.code !== 'session/not-found') {
          throw new Error(resolved.error.message || `Could not resume reading session (${resolved.error.code}).`)
        }
      }
      await this.deleteMapping(key)
    }

    // Fetch existing cloud chat history (best effort so handover still works offline or when empty).
    let cloudMessages: HandoverCloudMessage[] = []
    const warnings: string[] = []
    try {
      const historySignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(HISTORY_FETCH_TIMEOUT_MS)])
        : AbortSignal.timeout(HISTORY_FETCH_TIMEOUT_MS)
      const history = await this.client.requestJson<{ messages?: HandoverCloudMessage[] }>(
        `/api/books/${encodeURIComponent(request.bookId)}/chat?threadId=default`,
        { signal: historySignal },
      )
      if (Array.isArray(history?.messages)) {
        cloudMessages = history.messages
      }
    } catch {
      warnings.push('cloud_history_unavailable')
    }

    const title = formatBookSessionTitle(request.bookTitle)
    const { workspace, cwd } = await this.resolveTargetWorkspaceAndCwd(request.workspaceId, warnings)
    const now = Date.now()
    const { seed, importedCount } = buildNativeHandoverSeed(cloudMessages, title, now)
    const sessionId = `session-${crypto.randomUUID()}`

    const data = await sessionData.create(
      sessionId,
      { cwd, isSeeded: false, createdAt: now },
      { seed },
    )
    let closed = false
    try {
      await data.flush?.()
      await data.close()
      closed = true
    } catch (err) {
      if (!closed) await data.close().catch(() => undefined)
      throw err
    }

    if (workspace) {
      try {
        await workspace.attachSession(sessionId)
      } catch (err) {
        warnings.push(`workspace_attach_failed:${err instanceof Error ? err.message : String(err)}`)
      }
    }

    const resolved = await sessionController.resolveAgent(sessionId)
    if (!('agent' in resolved)) {
      throw new Error(resolved.error?.message || `Failed to activate handed-over session (${resolved.error?.code ?? 'unknown'}).`)
    }

    await this.saveMapping(key, {
      sessionId,
      bookId: request.bookId,
      bookTitle: request.bookTitle,
      createdAt: now,
      updatedAt: now,
      importedCount,
      seededEventCount: seed.length,
    })

    return {
      sessionId,
      reused: false,
      importedCount,
      title,
      ...(warnings.length > 0 ? { warning: warnings.join(',') } : {}),
    }
  }
}
