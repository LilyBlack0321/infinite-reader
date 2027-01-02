import assert from 'node:assert/strict'
import test from 'node:test'
import {
  effectiveProgressPercent,
  hasStartedReading,
  isBookFinished,
  mergeReadingProgress,
} from './progress.ts'

test('mergeReadingProgress keeps maxPercent, maxLeaf, and finishedAt when flipping backward', () => {
  const finished = mergeReadingProgress(
    null,
    { location: { leaf: 120 }, percent: 100 },
    1000,
  )
  assert.equal(finished.percent, 100)
  assert.equal(finished.maxPercent, 100)
  assert.equal(finished.maxLeaf, 120)
  assert.equal(finished.finishedAt, 1000)

  const revisited = mergeReadingProgress(
    finished,
    { location: { leaf: 12 }, percent: 10 },
    2000,
  )
  // Current position moves back for resume & page-thickness estimation...
  assert.deepEqual(revisited.location, { leaf: 12 })
  assert.equal(revisited.percent, 10)
  // ...while furthest progress and completion stay intact.
  assert.equal(revisited.maxPercent, 100)
  assert.equal(revisited.maxLeaf, 120)
  assert.equal(revisited.finishedAt, 1000)
  assert.equal(revisited.updatedAt, 2000)
})

test('mergeReadingProgress handles legacy records without maxPercent or finishedAt', () => {
  const merged = mergeReadingProgress(
    { location: { leaf: 68 }, percent: 68, updatedAt: 1000 },
    { location: { leaf: 8 }, percent: 8 },
    2000,
  )
  assert.equal(merged.percent, 8)
  assert.equal(merged.maxPercent, 68)
  assert.equal(merged.maxLeaf, 68)
  assert.equal(merged.finishedAt, null)

  // Legacy 100% record auto-promotes finishedAt without losing completion.
  const legacyDone = mergeReadingProgress(
    { location: { leaf: 200 }, percent: 100, updatedAt: 1000 },
    { location: { leaf: 20 }, percent: 10 },
    2000,
  )
  assert.equal(legacyDone.percent, 10)
  assert.equal(legacyDone.maxPercent, 100)
  assert.equal(legacyDone.finishedAt, 2000)
})

test('mergeReadingProgress supports explicit mark-finished and reset actions', () => {
  const reading = mergeReadingProgress(
    null,
    { location: { leaf: 30 }, percent: 30 },
    1000,
  )
  const done = mergeReadingProgress(reading, { finished: true }, 2000)
  assert.deepEqual(done.location, { leaf: 30 })
  assert.equal(done.percent, 30)
  assert.equal(done.maxPercent, 100)
  assert.equal(done.finishedAt, 2000)

  const reset = mergeReadingProgress(done, { reset: true }, 3000)
  assert.deepEqual(reset.location, { leaf: 0 })
  assert.equal(reset.percent, 0)
  assert.equal(reset.maxPercent, 0)
  assert.equal(reset.maxLeaf, 0)
  assert.equal(reset.finishedAt, null)
})

test('mergeReadingProgress ignores stale position updates while still merging higher max progress', () => {
  const current = mergeReadingProgress(
    null,
    { location: { leaf: 50 }, percent: 50 },
    2000,
  )
  const afterStale = mergeReadingProgress(
    current,
    { location: { leaf: 10 }, percent: 10, maxPercent: 75, maxLeaf: 75, updatedAt: 1000 },
    3000,
  )
  assert.deepEqual(afterStale.location, { leaf: 50 })
  assert.equal(afterStale.percent, 50)
  assert.equal(afterStale.maxPercent, 75)
  assert.equal(afterStale.maxLeaf, 75)

  // A stale offline reset must not wipe newer cross-device reading progress.
  const afterStaleReset = mergeReadingProgress(
    afterStale,
    { reset: true, updatedAt: 1000 },
    4000,
  )
  assert.deepEqual(afterStaleReset.location, { leaf: 50 })
  assert.equal(afterStaleReset.percent, 50)
  assert.equal(afterStaleReset.maxPercent, 75)
  assert.equal(afterStaleReset.maxLeaf, 75)
})

test('display helpers treat finishedAt or 100% as finished and keep unread at zero', () => {
  assert.equal(hasStartedReading({}), false)
  assert.equal(isBookFinished({}), false)
  assert.equal(effectiveProgressPercent({}), 0)

  assert.equal(hasStartedReading({ lastPercent: 10, maxPercent: 68 }), true)
  assert.equal(isBookFinished({ lastPercent: 10, maxPercent: 68 }), false)
  assert.equal(effectiveProgressPercent({ lastPercent: 10, maxPercent: 68 }), 68)

  assert.equal(isBookFinished({ lastPercent: 12, maxPercent: 12, finishedAt: 1234 }), true)
  assert.equal(effectiveProgressPercent({ lastPercent: 12, maxPercent: 12, finishedAt: 1234 }), 100)
  assert.equal(isBookFinished({ lastPercent: 100 }), true)
})
