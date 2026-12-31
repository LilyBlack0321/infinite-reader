export const MAX_JOURNAL_CONTENT_BYTES = 100 * 1024
export const MAX_JOURNAL_TOTAL_BYTES = 512 * 1024
export const MAX_JOURNAL_TITLE_CHARS = 120
export const MAX_JOURNAL_TAGS = 12
export const MAX_JOURNAL_TAG_CHARS = 24
export const MAX_JOURNAL_CONTENT_CHARS = 200_000
export const JOURNAL_PROMPT_EXCERPT_MAX_CHARS = 4_000
export const JOURNAL_PROMPT_DRAFT_MAX_CHARS = 12_000

export interface ReadingJournal {
  id: string
  bookId: string
  title: string
  contentMd: string
  tags: string[]
  wordCount: number
  agentThreadId: string
  createdAt: number
  updatedAt: number
}

export interface JournalDraftContext {
  journalId: string
  title?: string
  excerpt?: string
  contentMd?: string
  draftHash?: string
}

export function journalThreadId(journalId: string): string {
  return `journal:${journalId}`
}

export function sanitizeJournalTags(raw: readonly string[] | undefined | null): string[] {
  if (!raw?.length) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const cleaned = String(item ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .replace(/^#+/, '')
      .trim()
      .slice(0, MAX_JOURNAL_TAG_CHARS)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= MAX_JOURNAL_TAGS) break
  }
  return out
}

function stripMarkdownNoise(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>+|\*+|-+|\d+\.)\s+/gm, '')
    .replace(/[*_~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Count CJK ideographs individually and Latin/numeric tokens as words, ignoring Markdown syntax. */
export function countJournalWords(markdown: string): number {
  const text = stripMarkdownNoise(markdown)
  if (!text) return 0
  const cjk = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0
  const rest = text.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ')
  const latin = rest.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu)?.length ?? 0
  return cjk + latin
}

export function deriveJournalTitle(title: string, contentMd: string): string {
  const trimmed = title.replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_JOURNAL_TITLE_CHARS)
  if (trimmed) return trimmed
  const firstHeading = contentMd.match(/^\s{0,3}#{1,6}\s+(.+)$/m)?.[1]
  if (firstHeading) {
    const clean = stripMarkdownNoise(firstHeading).slice(0, MAX_JOURNAL_TITLE_CHARS)
    if (clean) return clean
  }
  const firstLine = contentMd
    .split(/\r?\n/)
    .map((line) => stripMarkdownNoise(line))
    .find((line) => line.length > 0)
  if (firstLine) {
    return firstLine.length > 40 ? `${firstLine.slice(0, 39)}…` : firstLine
  }
  return ''
}

export function journalSummary(contentMd: string, maxLen = 96): string {
  const plain = stripMarkdownNoise(contentMd)
  if (!plain) return ''
  return plain.length > maxLen ? `${plain.slice(0, maxLen - 1).trimEnd()}…` : plain
}

/** Deterministic FNV-1a hex fingerprint for lightweight KV-cache draft deduplication. */
export function computeDraftHash(text: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= ch + (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

export function formatJournalExportMarkdown(
  journal: ReadingJournal,
  meta?: { bookTitle?: string; bookAuthor?: string },
): string {
  const lines: string[] = []
  const heading = journal.title.trim() || 'Untitled reading note'
  lines.push(`# ${heading}`)
  const info: string[] = []
  if (meta?.bookTitle) {
    info.push(meta.bookAuthor ? `《${meta.bookTitle}》 · ${meta.bookAuthor}` : `《${meta.bookTitle}》`)
  }
  if (journal.tags.length > 0) {
    info.push(journal.tags.map((tag) => `#${tag}`).join(' '))
  }
  if (info.length > 0) {
    lines.push('')
    lines.push(`> ${info.join(' ｜ ')}`)
  }
  const body = journal.contentMd.trim()
  if (body) {
    lines.push('')
    lines.push(body)
  }
  lines.push('')
  return lines.join('\n')
}

export function formatHighlightSnippet(
  quote: string,
  noteText?: string | null,
  passageHref?: string | null,
  anchorLabel = '原文',
): string {
  const cleanQuote = quote.trim()
  if (!cleanQuote) return ''
  const quoted = cleanQuote
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
  const parts = [quoted]
  if (passageHref) {
    parts.push(`> — [${anchorLabel}](${passageHref})`)
  }
  const cleanNote = noteText?.trim()
  if (cleanNote) {
    parts.push('')
    parts.push(cleanNote)
  }
  return parts.join('\n')
}
