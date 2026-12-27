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
const MAX_TITLE_CHARS = 60
const MAX_SELECTION_QUOTE_CHARS = 2400
const HISTORY_FETCH_TIMEOUT_MS = 8000

interface StoredSessionMapping {
  readonly sessionId: string
  readonly bookId: string
  readonly bookTitle: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly importedCount: number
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
  readonly defaultEnvironmentId: string
  readonly sessionIds?: readonly string[]
  attachSession(sessionId: string): Promise<void>
}

interface MinimalWorkspaceRegistry {
  readonly archivedSessionIds?: readonly string[]
  readonly environments?: {
    mainDirectory(envId: string): string
  }
  get?(id: string): MinimalWorkspace | undefined
  list?(): readonly MinimalWorkspace[]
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
  const cleaned = bookTitle.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Infinite Reader'
  const base = `《${cleaned}》· 伴读`
  if (base.length <= MAX_TITLE_CHARS) return base
  const maxInner = Math.max(4, MAX_TITLE_CHARS - '《…》· 伴读'.length)
  return `《${cleaned.slice(0, maxInner)}…》· 伴读`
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

  private async saveMapping(key: string, entry: StoredSessionMapping): Promise<void> {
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
      if (!(key in data.entries)) return
      delete data.entries[key]
      await fs.mkdir(this.stateDir, { recursive: true, mode: 0o700 })
      const tmp = `${this.mapPath}.${process.pid}.${crypto.randomUUID()}.tmp`
      await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
      await fs.rename(tmp, this.mapPath)
    })
    this.writeChain = task.catch(() => undefined)
    await task
  }

  private async resolveTargetWorkspaceAndCwd(requestedWorkspaceId?: string): Promise<{
    workspace: MinimalWorkspace | undefined
    cwd: string
  }> {
    const workspaceRegistry = this.getService<MinimalWorkspaceRegistry>('workspaceRegistry')
    let workspace: MinimalWorkspace | undefined
    if (workspaceRegistry) {
      if (requestedWorkspaceId) {
        workspace = workspaceRegistry.get?.(requestedWorkspaceId)
      }
      if (!workspace && workspaceRegistry.list) {
        workspace = workspaceRegistry.list()[0]
      }
    }

    let cwd: string | undefined
    if (workspace && workspaceRegistry?.environments?.mainDirectory) {
      try {
        cwd = workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
      } catch {
        cwd = undefined
      }
    }

    if (!cwd) {
      cwd = path.join(this.stateDir, 'reading-workspace')
    }
    await fs.mkdir(cwd, { recursive: true, mode: 0o700 })

    const fsService = this.getService<MinimalFsService>('fs')
    try {
      cwd = fsService ? fsService.processPath(await fsService.resolve(cwd)) : await fs.realpath(cwd)
    } catch {
      /* keep mkdir'd absolute path */
    }
    return { workspace, cwd }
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
          const updated: StoredSessionMapping = {
            ...existing,
            bookTitle: request.bookTitle || existing.bookTitle,
            updatedAt: Date.now(),
          }
          await this.saveMapping(key, updated)
          return {
            sessionId: existing.sessionId,
            reused: true,
            importedCount: 0,
            title: formatBookSessionTitle(updated.bookTitle),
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
    const { workspace, cwd } = await this.resolveTargetWorkspaceAndCwd(request.workspaceId)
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
      } catch {
        warnings.push('workspace_attach_failed')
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
