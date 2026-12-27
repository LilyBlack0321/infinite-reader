import assert from 'node:assert/strict'
import test from 'node:test'
import { historyMessagesToUi, isDshChatSyncedEvent, sameAskMessages, shouldApplySyncedHistory } from './askHistorySync.ts'

test('historyMessagesToUi maps cloud roles and compares snapshots accurately', () => {
  const base = historyMessagesToUi([
    { id: 'u1', role: 'user', content: 'Hello', selection: { text: 'excerpt' }, citations: [] },
    { id: 'a1', role: 'assistant', content: 'World', selection: null, citations: [] },
  ])
  const same = historyMessagesToUi([
    { id: 'u1', role: 'user', content: 'Hello', selection: { text: 'excerpt' }, citations: [] },
    { id: 'a1', role: 'assistant', content: 'World', selection: null, citations: [] },
  ])
  assert.equal(sameAskMessages(base, same), true)

  const appended = [
    ...base,
    { id: 'u2', role: 'user' as const, text: 'Follow up', citations: [] },
  ]
  assert.equal(sameAskMessages(base, appended), false)

  const edited = [base[0]!, { ...base[1]!, text: 'World!' }]
  assert.equal(sameAskMessages(base, edited), false)
})

test('isDshChatSyncedEvent matches only the active book from the hosting DSH frame', () => {
  assert.equal(isDshChatSyncedEvent({ source: 'infinite-reader-host', type: 'chat-synced', bookId: 'b1' }, 'b1'), true)
  assert.equal(isDshChatSyncedEvent({ source: 'infinite-reader-host', type: 'chat-synced', bookId: 'b2' }, 'b1'), false)
  assert.equal(isDshChatSyncedEvent({ source: 'infinite-reader', type: 'chat-synced', bookId: 'b1' }, 'b1'), false)
  assert.equal(isDshChatSyncedEvent({ source: 'infinite-reader-host', type: 'other', bookId: 'b1' }, 'b1'), false)
  assert.equal(isDshChatSyncedEvent(null, 'b1'), false)
})

test('shouldApplySyncedHistory keeps optimistic handover prompt until D1 advances past baseline', () => {
  assert.equal(shouldApplySyncedHistory(2, null), true)
  assert.equal(shouldApplySyncedHistory(2, 2), false)
  assert.equal(shouldApplySyncedHistory(1, 2), false)
  assert.equal(shouldApplySyncedHistory(3, 2), true)
})
