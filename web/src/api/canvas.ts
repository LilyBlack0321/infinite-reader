import type {
  CanvasAnchor,
  CanvasCardKind,
  CanvasCitation,
  CanvasItem,
  CanvasSceneData,
  CanvasSide,
  CanvasSpec,
} from '../../../shared/canvas'
import { apiUrl } from '../embed.ts'
import { errorText, t } from '../i18n/runtime.ts'
import { api, ApiError, jsonBody, toApiError } from './http.ts'

export interface CanvasCreatePayload {
  id?: string
  annotationId?: string | null
  anchor: CanvasAnchor
  title?: string
  cardKind?: CanvasCardKind
  side?: CanvasSide
  offsetX?: number
  offsetY?: number
  width?: number
  rotation?: number
  z?: number
  pinned?: boolean
  collapsed?: boolean
  status?: 'running' | 'ready' | 'failed'
}

export interface CanvasPatchPayload {
  title?: string
  annotationId?: string | null
  side?: CanvasSide
  offsetX?: number
  offsetY?: number
  width?: number
  rotation?: number
  z?: number
  pinned?: boolean
  collapsed?: boolean
  scene?: CanvasSceneData
  userEdited?: boolean
}

export interface CanvasRunPayload {
  operationId?: string
  instruction: string
  preferredKind?: CanvasCardKind
  selection?: { text: string; chapterTitle?: string; anchor?: Record<string, unknown> }
  context?: { before?: string; after?: string; chapterTitle?: string }
  readingPosition?: { chapter: number; start: number; chapterHref?: string; chapterTitle?: string }
}

export interface CanvasStatusResponse {
  item: CanvasItem
  pending: { operationId: string; messageId: string; userMessageId: string } | null
}

export type CanvasRunEvent =
  | { type: 'meta'; citations: CanvasCitation[]; retrieval?: string }
  | { type: 'tool'; name: string }
  | { type: 'canvas_card'; itemId: string; spec: CanvasSpec; scene: CanvasSceneData; citations: CanvasCitation[] }
  | { type: 'answer'; text: string }
  | { type: 'done'; status?: string }
  | { type: 'error'; code?: string; message: string }

async function* consumeCanvasSse(res: Response, fallbackItemId: string): AsyncGenerator<CanvasRunEvent> {
  if (!res.ok) throw await toApiError(res)
  if (!res.body) throw new ApiError(500, 'stream_unavailable', t('Connection interrupted. Please try again.'))
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const parseBlock = (block: string): CanvasRunEvent | null => {
    let name = 'message'
    const data: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) name = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    if (!data.length) return null
    const parsed = JSON.parse(data.join('\n')) as Record<string, unknown>
    if (name === 'meta') return { type: 'meta', citations: (parsed.citations as CanvasCitation[]) ?? [], retrieval: parsed.retrieval as string | undefined }
    if (name === 'tool') return { type: 'tool', name: String(parsed.name ?? '') }
    if (name === 'canvas_card') return { type: 'canvas_card', itemId: String(parsed.itemId ?? fallbackItemId), spec: parsed.spec as CanvasSpec, scene: parsed.scene as CanvasSceneData, citations: (parsed.citations as CanvasCitation[]) ?? [] }
    if (name === 'answer') return { type: 'answer', text: String(parsed.text ?? '') }
    if (name === 'done') return { type: 'done', status: parsed.status as string | undefined }
    if (name === 'error') {
      const code = parsed.code as string | undefined
      const rawMsg = String(parsed.message ?? '')
      const message = code === 'dsh_canvas_failed' && rawMsg
        ? (t(rawMsg) !== rawMsg ? t(rawMsg) : rawMsg)
        : errorText(rawMsg || '画布生成失败', '画布生成失败')
      return { type: 'error', code, message }
    }
    return null
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buf += done ? dec.decode() : dec.decode(value, { stream: true })
      if (done && buf.trim()) buf += '\n\n'
      let m: RegExpExecArray | null
      while ((m = /\r?\n\r?\n/.exec(buf))) {
        const block = buf.slice(0, m.index)
        buf = buf.slice(m.index + m[0].length)
        const ev = parseBlock(block)
        if (!ev) continue
        yield ev
        if (ev.type === 'done' || ev.type === 'error') return
      }
      if (done) throw new Error(t('Connection interrupted. Please try again.'))
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export const canvasApi = {
  async list(bookId: string, signal?: AbortSignal): Promise<CanvasItem[]> {
    const res = await api<{ items: CanvasItem[] }>(`/books/${encodeURIComponent(bookId)}/canvas`, { signal })
    return res.items
  },
  async status(bookId: string, itemId: string, signal?: AbortSignal): Promise<CanvasStatusResponse> {
    return api<CanvasStatusResponse>(
      `/books/${encodeURIComponent(bookId)}/canvas/${encodeURIComponent(itemId)}/status`,
      { signal },
    )
  },
  async create(bookId: string, payload: CanvasCreatePayload): Promise<CanvasItem> {
    const res = await api<{ item: CanvasItem }>(`/books/${encodeURIComponent(bookId)}/canvas`, {
      method: 'POST',
      body: jsonBody(payload),
    })
    return res.item
  },
  async importSpec(bookId: string, itemId: string, spec: CanvasSpec, citations: CanvasCitation[] = []): Promise<CanvasItem> {
    const res = await api<{ item: CanvasItem }>(
      `/books/${encodeURIComponent(bookId)}/canvas/${encodeURIComponent(itemId)}/import`,
      {
        method: 'POST',
        body: jsonBody({ status: 'ready', spec, citations }),
      },
    )
    return res.item
  },
  async patch(bookId: string, itemId: string, payload: CanvasPatchPayload): Promise<CanvasItem> {
    const res = await api<{ item: CanvasItem }>(`/books/${encodeURIComponent(bookId)}/canvas/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: jsonBody(payload),
    })
    return res.item
  },
  async remove(bookId: string, itemId: string): Promise<void> {
    await api(`/books/${encodeURIComponent(bookId)}/canvas/${encodeURIComponent(itemId)}`, { method: 'DELETE' })
  },
  async cancel(bookId: string, itemId: string, operationId: string): Promise<void> {
    await api(`/books/${encodeURIComponent(bookId)}/canvas/${encodeURIComponent(itemId)}/cancel`, {
      method: 'POST',
      body: jsonBody({ operationId }),
    }).catch(() => undefined)
  },
  async *run(bookId: string, itemId: string, payload: CanvasRunPayload, signal?: AbortSignal): AsyncGenerator<CanvasRunEvent> {
    const res = await fetch(
      apiUrl(`/books/${encodeURIComponent(bookId)}/canvas/${encodeURIComponent(itemId)}/run`),
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, operationId: payload.operationId ?? crypto.randomUUID() }),
        signal,
      },
    )
    yield* consumeCanvasSse(res, itemId)
  },
  async *stream(bookId: string, itemId: string, operationId: string, signal?: AbortSignal): AsyncGenerator<CanvasRunEvent> {
    const res = await fetch(
      apiUrl(`/books/${encodeURIComponent(bookId)}/canvas/${encodeURIComponent(itemId)}/stream?operationId=${encodeURIComponent(operationId)}`),
      {
        method: 'GET',
        credentials: 'include',
        signal,
      },
    )
    yield* consumeCanvasSse(res, itemId)
  },
}
