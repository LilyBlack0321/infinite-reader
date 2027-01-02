export interface ReadingProgressRecord {
  location?: unknown
  percent?: number
  chapterIndex?: number
  /** Monotonic furthest reading percent (0..100). Never decreases except on explicit reset. */
  maxPercent?: number
  /** Monotonic furthest desktop leaf index. Never decreases except on explicit reset. */
  maxLeaf?: number
  /** Timestamp when the book was first completed (reached last page or manually marked). */
  finishedAt?: number | null
  updatedAt: number
}

export interface ReadingProgressPatch {
  location?: unknown
  percent?: number
  chapterIndex?: number
  maxPercent?: number
  maxLeaf?: number
  finishedAt?: number | null
  updatedAt?: number
  /** Explicit user action to mark finished (sets finishedAt & maxPercent=100). */
  finished?: boolean
  /** Explicit user action to reset progress for a fresh re-read. */
  reset?: boolean
}

export interface ProgressSnapshot {
  lastPercent?: number
  maxPercent?: number
  finishedAt?: number | null
}

function clampPct(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(100, Math.max(0, value))
}

function clampLeaf(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return Math.floor(value)
}

function leafOf(location: unknown): number | undefined {
  if (!location || typeof location !== 'object' || Array.isArray(location)) return undefined
  return clampLeaf((location as { leaf?: unknown }).leaf)
}

/**
 * Display percentage for shelf rings / book cards: prefers the monotonic
 * furthest progress, falling back to current percent for legacy records.
 */
export function effectiveProgressPercent(meta: ProgressSnapshot): number {
  if (meta.finishedAt && meta.finishedAt > 0) return 100
  const raw = clampPct(meta.maxPercent) ?? clampPct(meta.lastPercent) ?? 0
  return Math.round(raw)
}

/**
 * Whether a book is considered finished. Legacy records that reached 100%
 * count as finished even before finishedAt was introduced.
 */
export function isBookFinished(meta: ProgressSnapshot): boolean {
  if (meta.finishedAt && meta.finishedAt > 0) return true
  const maxPct = clampPct(meta.maxPercent) ?? clampPct(meta.lastPercent) ?? 0
  return maxPct >= 100
}

/**
 * Whether the book has been started (any non-zero progress or finished).
 */
export function hasStartedReading(meta: ProgressSnapshot): boolean {
  return isBookFinished(meta) || effectiveProgressPercent(meta) > 0
}

/**
 * Merge a reading progress update into an existing stored record while keeping
 * furthest progress (maxPercent/maxLeaf) and completion (finishedAt) monotonic
 * unless the user explicitly resets progress.
 */
export function mergeReadingProgress(
  existing: ReadingProgressRecord | null | undefined,
  incoming: ReadingProgressPatch,
  nowTs: number,
): ReadingProgressRecord {
  const stalePosition =
    incoming.updatedAt !== undefined &&
    typeof existing?.updatedAt === 'number' &&
    incoming.updatedAt < existing.updatedAt

  if (incoming.reset) {
    if (stalePosition && existing) return existing
    return {
      location: incoming.location ?? { leaf: 0 },
      percent: 0,
      ...(incoming.chapterIndex !== undefined ? { chapterIndex: incoming.chapterIndex } : {}),
      maxPercent: 0,
      maxLeaf: 0,
      finishedAt: null,
      updatedAt: nowTs,
    }
  }

  const prevPercent = clampPct(existing?.percent)
  const prevMaxPercent = Math.max(clampPct(existing?.maxPercent) ?? 0, prevPercent ?? 0)
  const prevLeaf = leafOf(existing?.location)
  const prevMaxLeaf = Math.max(clampLeaf(existing?.maxLeaf) ?? 0, prevLeaf ?? 0)
  const prevFinishedAt = typeof existing?.finishedAt === 'number' && existing.finishedAt > 0 ? existing.finishedAt : null

  const nextPercent = clampPct(incoming.percent)
  const nextLeaf = leafOf(incoming.location)
  const incomingMaxPercent = clampPct(incoming.maxPercent)
  const incomingMaxLeaf = clampLeaf(incoming.maxLeaf)

  const location = stalePosition
    ? existing!.location
    : incoming.location !== undefined
      ? incoming.location
      : existing?.location

  const percent = stalePosition
    ? prevPercent
    : nextPercent !== undefined
      ? nextPercent
      : prevPercent

  const chapterIndex = stalePosition
    ? existing?.chapterIndex
    : incoming.chapterIndex !== undefined
      ? incoming.chapterIndex
      : existing?.chapterIndex

  let finishedAt: number | null = prevFinishedAt
  if (incoming.finished === true) {
    finishedAt = prevFinishedAt ?? (typeof incoming.finishedAt === 'number' && incoming.finishedAt > 0 ? incoming.finishedAt : nowTs)
  } else if (incoming.finished === false) {
    finishedAt = null
  } else if (!finishedAt && typeof incoming.finishedAt === 'number' && incoming.finishedAt > 0) {
    finishedAt = incoming.finishedAt
  } else if (!finishedAt && ((nextPercent !== undefined && nextPercent >= 100) || (incomingMaxPercent !== undefined && incomingMaxPercent >= 100) || prevMaxPercent >= 100)) {
    finishedAt = nowTs
  }

  const maxPercent = finishedAt
    ? 100
    : Math.max(prevMaxPercent, incomingMaxPercent ?? 0, nextPercent ?? 0)

  const maxLeaf = Math.max(prevMaxLeaf, incomingMaxLeaf ?? 0, nextLeaf ?? 0)

  return {
    ...(location !== undefined ? { location } : {}),
    ...(percent !== undefined ? { percent } : {}),
    ...(chapterIndex !== undefined ? { chapterIndex } : {}),
    maxPercent,
    maxLeaf,
    finishedAt,
    updatedAt: nowTs,
  }
}
