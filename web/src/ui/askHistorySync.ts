import type { ChatMessage, Citation } from '../api/ask'

export interface AskMsgSnapshot {
  id: string
  role: 'user' | 'ai'
  text: string
  selection?: string
  streaming?: boolean
  handoverPending?: boolean
  error?: boolean
  interrupted?: boolean
  citations?: Citation[]
  status?: string
}

export function historyMessagesToUi(messages: readonly ChatMessage[]): AskMsgSnapshot[] {
  return messages.map((m) => ({
    id: m.id,
    role: m.role === 'assistant' ? 'ai' : 'user',
    text: m.content,
    interrupted: m.interrupted,
    selection: m.selection?.text,
    citations: m.citations,
  }))
}

export function sameAskMessages(a: readonly AskMsgSnapshot[], b: readonly AskMsgSnapshot[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    if (
      x.id !== y.id
      || x.role !== y.role
      || x.text !== y.text
      || Boolean(x.interrupted) !== Boolean(y.interrupted)
      || (x.selection ?? '') !== (y.selection ?? '')
      || Boolean(x.streaming) !== Boolean(y.streaming)
      || Boolean(x.handoverPending) !== Boolean(y.handoverPending)
      || Boolean(x.error) !== Boolean(y.error)
      || JSON.stringify(x.citations ?? []) !== JSON.stringify(y.citations ?? [])
    ) {
      return false
    }
  }
  return true
}

export function isDshChatSyncedEvent(
  data: unknown,
  currentBookId: string,
): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  const ev = data as { source?: unknown; type?: unknown; bookId?: unknown }
  if (ev.source !== 'infinite-reader-host' || ev.type !== 'chat-synced') return false
  if (typeof ev.bookId !== 'string' || !ev.bookId) return false
  return ev.bookId === currentBookId
}

/**
 * Avoid clearing an optimistic DSH handover question if D1 has not yet committed
 * the newly sent turn when a silent refresh runs.
 */
export function shouldApplySyncedHistory(
  restoredCount: number,
  handoverBaseline: number | null,
): boolean {
  if (handoverBaseline === null) return true
  return restoredCount > handoverBaseline
}
